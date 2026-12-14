import { evaluate, ms } from './engine.js';
import * as life from './lifecycle.js';

/**
 * One pass of continuous monitoring. Pure: takes a snapshot, returns what changed.
 * Every permit is judged against the same snapshot, so the result does not depend
 * on iteration order.
 *
 * @param acts         all activity records (snapshot)
 * @param site         site model
 * @param now          ISO time
 * @param sopStatus    { [pageId]: { version } | { missing: true } | { error: true } }
 * @param opts         { rules, escalationMinutes }
 * @returns { changed: record[], events: event[] }
 */
export function runMonitor(acts, site, now, sopStatus = {}, { rules, escalationMinutes = 15 } = {}) {
  const changed = [];
  const events = [];
  const t = ms(now);

  for (const act of acts) {
    if (act.kind === 'workorder') {
      if (act.status === 'scheduled' && ms(act.end) <= t) {
        changed.push({ ...act, status: 'done', audit: [...(act.audit || []), { at: now, by: 'PermitLock', action: 'ENDED', note: 'Scheduled window ended' }] });
      }
      continue;
    }
    const base = { key: act.key, summary: act.summary, zoneId: act.zoneId, at: now };

    // Stop-work loop: until the holder confirms, escalate every escalationMinutes.
    if (act.status === 'suspended') {
      const s = act.suspension;
      if (s?.stopConfirmed === false) {
        const n = Math.floor((t - ms(s.at)) / (escalationMinutes * 60_000));
        if (n > (s.escalations || 0)) {
          changed.push({ ...act, suspension: { ...s, escalations: n }, audit: [...(act.audit || []), { at: now, by: 'PermitLock', action: 'ESCALATED', note: `No stop confirmation after ${n * escalationMinutes} min` }] });
          events.push({ ...base, id: `ESCALATED:${act.key}:${s.at}:${n}`, type: 'ESCALATED', severity: 'critical', minutes: n * escalationMinutes,
            message: `STOP WORK not confirmed after ${n * escalationMinutes} minutes. Shift lead alerted.` });
        }
      }
      continue;
    }
    // A request nobody approved before its window ended is dead: drop it from the approval queue.
    if (act.status === 'requested' && !act.stillWorking && ms(act.end) <= t) {
      changed.push({ ...life.expire(act, now), audit: [...(act.audit || []), { at: now, by: 'PermitLock', action: 'EXPIRED', note: 'Window ended before approval' }] });
      continue;
    }
    if (act.status !== 'approved' && act.status !== 'active') continue;

    const cycle = act.approvedAt || '';
    let next = act;

    if (ms(act.end) <= t) {
      // Nobody signed on: the permit simply lapses. Signed-on work past its window is an overrun.
      if (act.status === 'approved') {
        changed.push(life.expire(act, now));
        events.push({ ...base, id: `EXPIRED:${act.key}:${cycle}`, type: 'EXPIRED', severity: 'info', message: 'Permit window closed before anyone signed on.' });
        continue;
      }
      if (!act.overrun) {
        next = { ...next, overrun: true };
        events.push({ ...base, id: `OVERRUN:${act.key}:${cycle}`, type: 'OVERRUN', severity: 'warning',
          message: act.locks === 'applied' ? 'Permit window has passed and locks are still applied. Sign off or extend the permit.' : 'Permit window has passed and the holder is still signed on.' });
      }
    }

    // An overrunning permit is still on site, so judge it over the next hour too.
    const target = ms(act.end) <= t ? { ...act, end: new Date(t + 3600_000).toISOString() } : act;
    const { conflicts } = evaluate(target, acts, site, now, { rules });
    const blocks = conflicts.filter((c) => c.severity === 'BLOCK');
    if (blocks.length) {
      const reason = `Conflict: ${blocks.map((c) => `${c.otherKey} (${c.reason})`).join('; ')}`;
      changed.push(life.suspend(act, now, reason, blocks));
      events.push({
        ...base, id: `SUSPENDED:${act.key}:${cycle}`, type: 'SUSPENDED', severity: 'critical', wasActive: act.status === 'active',
        message: `${act.status === 'active' ? 'STOP WORK. ' : ''}Permit suspended: new conflicting work.`, conflicts: blocks,
        causedBy: [...new Set(blocks.map((c) => c.otherKey))],
      });
      continue;
    }

    if (act.sopPageId) {
      const s = sopStatus[act.sopPageId];
      if (s?.missing) {
        changed.push(life.suspend(act, now, 'The procedure (SOP) this permit relies on was deleted or is no longer accessible.'));
        events.push({ ...base, id: `SUSPENDED:${act.key}:${cycle}`, type: 'SUSPENDED', severity: 'critical', wasActive: act.status === 'active', message: 'Permit suspended: SOP no longer available.', causedBy: [] });
        continue;
      }
      if (s?.version != null && act.sopVersion != null && s.version !== act.sopVersion) {
        changed.push(life.suspend(act, now, `The SOP changed after approval (v${act.sopVersion} → v${s.version}). Review the new procedure and re-approve.`));
        events.push({ ...base, id: `SUSPENDED:${act.key}:${cycle}`, type: 'SUSPENDED', severity: 'critical', wasActive: act.status === 'active', message: 'Permit suspended: SOP revised after approval.', causedBy: [] });
        continue;
      }
      const unverified = !s || s.error || act.sopVersion == null;
      if (unverified && !act.sopUnverified) {
        next = { ...next, sopUnverified: true };
        events.push({ ...base, id: `SOPU:${act.key}:${cycle}`, type: 'SOP_UNVERIFIED', severity: 'warning', message: 'Could not confirm the SOP version. Check the procedure manually.' });
      } else if (!unverified && act.sopUnverified) {
        next = { ...next, sopUnverified: false };
      }
    }

    const fresh = conflicts.filter((c) => !(act.notified || []).includes(c.id));
    if (fresh.length) {
      next = { ...next, notified: [...(act.notified || []), ...fresh.map((c) => c.id)] };
      for (const c of fresh) {
        events.push({ ...base, id: `WARN:${act.key}:${c.id}`, type: 'NEW_WARNING', severity: 'warning', message: `New warning from ${c.otherKey}: ${c.reason}`, conflicts: [c], causedBy: [c.otherKey] });
      }
    }

    if (next.status === 'approved' && ms(next.start) <= t && !next.windowOpen) {
      next = { ...next, windowOpen: true };
      events.push({ ...base, id: `WINDOW_OPEN:${act.key}:${cycle}`, type: 'WINDOW_OPEN', severity: 'info', message: 'Permit window is open. The holder can sign on.' });
    }
    if (next !== act) changed.push(next);
  }
  return { changed, events };
}
