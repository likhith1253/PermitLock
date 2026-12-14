import { HAZARDS, RULES } from './catalog.js';
import { DEFAULT_SITE } from './site.js';
import { evaluate, validateActivity, ms, isLiveHazard, endOf, downstream } from './engine.js';
import * as life from './lifecycle.js';
import { runMonitor } from './monitor.js';
import { demoBaseline, DEMO_EVENTS, DEMO_SIGNAL } from './demo.js';

const H = 3600_000;
const TERMINAL = ['closed', 'expired', 'cancelled', 'done'];
/** What the issue's "PermitLock state" field shows. */
export function stateOf(rec) {
  if (rec.locks === 'applied' && rec.status !== 'suspended') return 'LOCKS APPLIED';
  return { requested: 'REQUESTED', approved: 'READY', active: 'ACTIVE', suspended: 'SUSPENDED', closed: 'SIGNED OFF', expired: 'EXPIRED',
    cancelled: 'CANCELLED', scheduled: 'SCHEDULED', done: 'DONE' }[rec.status] || rec.status.toUpperCase();
}

export const DEFAULT_SETTINGS = { timezone: 'Europe/London', escalationMinutes: 15, shiftLead: null, shiftTimes: ['07:00', '19:00'] };
const iso = (t) => new Date(t).toISOString();

/** What a shift handover needs to know about one job. Stored on the Jira issue as a property. */
export function handoverFacts(rec, state) {
  return {
    state, zone: rec.zoneId || null, hazard: rec.hazard || null, kind: rec.kind || null,
    end: rec.end || null, holder: rec.status === 'active' ? rec.signedOnByName || null : null,
    locksSince: rec.locks === 'applied' ? rec.locksAppliedAt || null : null,
    locks: rec.locks === 'applied' ? (rec.isolation?.points || []).map((p) => `${p.label} (${p.lockNo})`).join('; ').slice(0, 300) || null : null,
    isolationUnverified: rec.locks === 'applied' && !!rec.isolation && !rec.isolation.verifiedAt,
    stopUnconfirmed: rec.suspension?.stopConfirmed === false,
    pulledFor: rec.status === 'suspended' ? String(rec.suspension?.reason || '').slice(0, 200) || null : null,
    handoverTo: rec.handoverToName || null, handoverNote: rec.handoverNote || null,
  };
}

export class ServiceError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * All PermitLock use cases. Every surface (UI resolvers, Rovo/MCP actions,
 * triggers, the local demo) goes through here.
 *
 * store: { get(key), set(key, value), del(key), list(prefix) -> [{key, value}] }
 * jira:  { canAccess, visibleKeys, isAdmin, getIssueSummary, getUserName, comment, addLabel, notify, createIssue, getPageVersion }
 * clock: () => ISO string
 */
export function createService({ store, jira, clock = () => new Date().toISOString() }) {
  const site = async () => (await store.get('site')) || DEFAULT_SITE;
  const settings = async () => ({ ...DEFAULT_SETTINGS, ...((await store.get('settings')) || {}) });
  const ruleSet = async () => (await store.get('rules')) || { version: 1, rules: RULES, history: [] };
  // Everything one evaluation needs, read once.
  const snapshot = async () => {
    const [acts, s, rs] = await Promise.all([activities(), site(), ruleSet()]);
    return { acts, s, rules: rs.rules.filter((r) => r.severity !== 'OFF') };
  };
  // Live records sit under act:, finished ones move to arch: so monitor runs stay small.
  const activities = async () => (await store.list('act:')).map((e) => e.value);
  const read = async (key) => (await store.get(`act:${key}`)) || (await store.get(`arch:${key}`));
  const getAct = async (key) => {
    const a = await read(key);
    if (!a) throw new ServiceError('NOT_FOUND', `${key} is not registered with PermitLock.`);
    return a;
  };

  // Site-wide views keep every conflict (a safety board must not hide a hazard) but blank the
  // text of issues the reader can't open in Jira. user undefined = trusted internal caller.
  async function redact(result, user) {
    if (!user) return result;
    const keys = new Set();
    JSON.stringify(result, (k, v) => ((k === 'key' || k === 'otherKey') && typeof v === 'string' && keys.add(v), v));
    // Building signals are site facts, not Jira issues: everyone may see them.
    const issueKeys = [...keys].filter((k) => !k.startsWith('SIG-'));
    const visible = user.id ? await jira.visibleKeys(issueKeys, user) : [];
    const hidden = new Set(issueKeys.filter((k) => !visible.includes(k)));
    if (!hidden.size) return result;
    const walk = (v) => {
      if (Array.isArray(v)) return v.map(walk);
      if (!v || typeof v !== 'object') return v;
      const out = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
      if (hidden.has(out.key) && 'summary' in out) out.summary = 'Restricted work item';
      if (hidden.has(out.otherKey) && 'otherSummary' in out) out.otherSummary = 'Restricted work item';
      return out;
    };
    return walk(result);
  }

  async function requireAdmin(user) {
    if (user && !user.system && !(await jira.isAdmin(user))) {
      throw new ServiceError('FORBIDDEN', 'Only Jira administrators can load or drive the demo.');
    }
  }

  // Checks the person can see the issue, and for approvals that they are a project admin.
  // System callers (triggers) and internal demo steps skip this.
  async function authorize(key, user, action) {
    if (!user || user.system) return;
    if (await jira.canAccess(key, user, action)) return;
    throw new ServiceError('FORBIDDEN', action === 'approve' ? 'Only administrators of this Jira project can approve permits.' : `You do not have access to ${key}.`);
  }

  // shortcut: read-compare-write, not atomic. Forge KVS has no compare-and-set we can
  // rely on here; the window is milliseconds and the next monitor pass self-heals.
  // Upgrade to KVS transactions if runs start colliding in practice.
  async function save(rec, expectedRev) {
    const current = await store.get(`act:${rec.key}`);
    if (current && expectedRev !== undefined && (current.rev || 0) !== expectedRev) return false;
    const next = { ...rec, rev: (current?.rev || 0) + 1 };
    if (TERMINAL.includes(rec.status)) {
      await store.set(`arch:${rec.key}`, next);
      await store.del(`act:${rec.key}`);
    } else {
      await store.set(`act:${rec.key}`, next);
    }
    if (!rec.signal && (!current || stateOf(current) !== stateOf(rec))) await mirror(rec);
    return true;
  }

  // Jira mirrors are best-effort: a failed field write must never block a safety state change.
  async function mirror(rec) {
    try {
      await jira.syncState?.(rec.key, stateOf(rec), rec);
      await syncOk(rec.key);
    } catch (e) {
      console.warn(`state sync ${rec.key}: ${e.message}`);
      await syncFailed(rec.key, e);
    }
  }

  // Kept so the board can show it: site admins may not see Forge logs.
  // A later success on the same thing clears the warning, so the board never shows a stale problem.
  const syncOk = async (key) => {
    const last = await store.get('syncError');
    if (last?.key === key) await store.del('syncError');
  };
  const syncFailed = (key, e) => store.set('syncError', { key, message: String(e.message).slice(0, 300), at: clock() }).catch(() => {});

  async function userName(accountId) {
    if (!accountId) return 'Unknown';
    try {
      return (await jira.getUserName(accountId)) || accountId;
    } catch {
      return accountId;
    }
  }

  async function pushAlert(event, delivery) {
    const ts = ms(event.at);
    const key = `alert:${String(9e15 - ts).padStart(16, '0')}:${event.id}`;
    await store.set(key, { ...event, delivery });
  }

  async function alerts(limit = 30) {
    const all = await store.list('alert:');
    return all.sort((a, b) => (a.key < b.key ? -1 : 1)).slice(0, limit).map((e) => e.value);
  }

  // Outbox: an event is written to out:<id> before the state change is saved, delivered from
  // there, and only moved to fx:<id> (done) once every part succeeded. Failed parts retry with
  // backoff on later passes; parts that already worked are not repeated.
  async function enqueue(event) {
    if ((await store.get(`fx:${event.id}`)) || (await store.get(`out:${event.id}`))) return false;
    await store.set(`out:${event.id}`, { event, attempts: 0, nextAt: event.at, done: [] });
    return true;
  }

  async function send(entry, byKey, conf) {
    const { event } = entry;
    const done = [...(entry.done || [])];
    const failures = [];
    const attempt = async (what, fn) => {
      if (done.includes(what)) return;
      try {
        await fn();
        done.push(what);
      } catch (e) {
        failures.push(`${what}: ${e.message}`);
      }
    };
    const where = (c) => (c.relation === 'same' ? 'same zone' : c.relation === 'adjacent' ? 'adjacent zone' : c.relation === 'dependent' ? `connected by ${c.edge}` : 'on site');
    const lines = (event.conflicts || []).map((c) => `• ${c.otherKey} — ${c.otherSummary} (${where(c)}). ${c.reason} [${c.ref}]`);
    const rec = byKey[event.key];
    // Issues the app created have no human reporter or watchers, so name the permit's own people.
    const real = (id) => typeof id === 'string' && id && !id.startsWith('demo:') && !['jira', 'system'].includes(id);
    const people = [...new Set([rec?.requestedBy, rec?.signedOnBy, rec?.approvedBy, conf.shiftLead].filter(real))];
    if (event.type === 'SUSPENDED') {
      const head = event.wasActive ? '⛔ STOP WORK — PermitLock suspended this permit while work was in progress.' : '⛔ PermitLock suspended this permit.';
      const tail = event.wasActive
        ? `Stop, make the area safe, then press "Stopped and made safe" in the PermitLock panel. The shift lead is alerted if nobody confirms within ${conf.escalationMinutes} minutes.`
        : 'The permit needs re-approval before work can start.';
      const body = [head, rec?.suspension?.reason || event.message, ...lines, tail].join('\n');
      await attempt('comment', () => jira.comment(event.key, body));
      await attempt('label', () => jira.addLabel(event.key, 'permit-suspended'));
      await attempt('hold', () => jira.holdWork?.(event.key));
      await attempt('notify', () => jira.notify(event.key, `STOP WORK: permit ${event.key} suspended`, body, people));
      for (const other of (event.causedBy || []).filter((k) => !k.startsWith('SIG-'))) {
        await attempt(`comment ${other}`, () => jira.comment(other, `⚠ PermitLock: this work conflicts with permit ${event.key} (${event.summary}), which has been suspended. Coordinate with the permit holder before starting.`));
      }
    } else if (event.type === 'NEW_WARNING') {
      await attempt('comment', () => jira.comment(event.key, ['⚠ PermitLock: new warning on this permit.', ...lines].join('\n')));
    } else if (event.type === 'ESCALATED') {
      const body = `🚨 PermitLock: STOP WORK on ${event.key} has not been confirmed after ${event.minutes} minutes. Someone must check the work area now.`;
      await attempt('comment', () => jira.comment(event.key, body));
      await attempt('notify', () => jira.notify(event.key, `ESCALATION: STOP WORK on ${event.key} not confirmed`, body, conf.shiftLead ? [conf.shiftLead] : []));
    } else if (event.type === 'SIGNED_OFF') {
      const r = rec || (await read(event.key));
      if (r) await attempt('comment', () => jira.comment(event.key, permitPack(r, conf.timezone)));
    } else if (event.type === 'OVERRUN') {
      await attempt('comment', () => jira.comment(event.key, `⏱ PermitLock: ${event.message}`));
    }
    return { done, failures };
  }

  async function flush(byKey) {
    const now = clock();
    const conf = await settings();
    for (const { key, value } of await store.list('out:')) {
      if (ms(value.nextAt) > ms(now)) continue;
      const { done, failures } = await send(value, byKey, conf);
      if (!failures.length || value.attempts >= 5) {
        await store.set(`fx:${value.event.id}`, now);
        await store.del(key);
        await pushAlert(value.event, failures.length ? { ok: false, failures, gaveUp: true } : { ok: true });
      } else {
        const wait = 60_000 * 2 ** value.attempts;
        await store.set(key, { ...value, done, attempts: value.attempts + 1, nextAt: iso(ms(now) + wait), failures });
        await pushAlert(value.event, { ok: false, failures, retrying: true });
      }
    }
  }

  async function sopStatusFor(acts) {
    const ids = [...new Set(acts.filter((a) => a.kind === 'permit' && ['approved', 'active'].includes(a.status) && a.sopPageId).map((a) => a.sopPageId))];
    const out = {};
    for (const id of ids) {
      try {
        out[id] = await jira.getPageVersion(id);
      } catch {
        out[id] = { error: true };
      }
    }
    return out;
  }

  async function monitor() {
    const now = clock();
    await store.set('monitor:last', now);
    const [{ acts, s, rules }, conf] = await Promise.all([snapshot(), settings()]);
    const { changed, events } = runMonitor(acts, s, now, await sopStatusFor(acts), { rules, escalationMinutes: conf.escalationMinutes });
    const byKey = Object.fromEntries(acts.map((a) => [a.key, a]));
    const fresh = [];
    for (const e of events) if (await enqueue(e)) fresh.push(e);
    for (const rec of changed) {
      if (await save(rec, byKey[rec.key].rev || 0)) byKey[rec.key] = rec;
      // Lost the write race: drop its events, the next pass judges the newer record.
      else for (const e of fresh.filter((x) => x.key === rec.key)) await store.del(`out:${e.id}`);
    }
    await flush(byKey);
    return fresh;
  }

  // Screens refresh every few seconds; a full pass at most once a minute is enough for them.
  // Triggers and every write still run the monitor straight away.
  async function monitorIfStale() {
    const last = await store.get('monitor:last');
    if (!last || ms(clock()) - ms(last) >= 60_000) await monitor();
  }

  function describe(rec, acts, s, now, rules) {
    const live = !TERMINAL.includes(rec.status) || rec.locks === 'applied';
    const ev = live ? evaluate(rec, acts, s, now, { rules }) : { verdict: 'CLEAR', conflicts: [] };
    return {
      ...rec,
      hazardLabel: HAZARDS[rec.hazard]?.label || rec.hazard,
      zoneName: s.zones.find((z) => z.id === rec.zoneId)?.name || rec.zoneId,
      equipmentName: rec.equipmentId ? (s.equipment || []).find((e) => e.id === rec.equipmentId)?.name || rec.equipmentId : null,
      verdict: ev.verdict,
      conflicts: ev.conflicts,
      causedSuspensionOf: acts.filter((p) => p.status === 'suspended' && p.suspension?.conflicts?.some((c) => c.otherKey === rec.key)).map((p) => ({ key: p.key, summary: p.summary })),
      // conflicts against requested permits too, so planners see collisions early
      pending: live ? evaluate(rec, [], s, now, { rules, soft: acts.filter((a) => a.kind === 'permit' && a.status === 'requested') }).conflicts.map((c) => ({ ...c, pending: true })) : [],
    };
  }

  async function getIssue(key, user) {
    await authorize(key, user, 'view');
    await monitorIfStale();
    const { acts, s, rules } = await snapshot();
    const rec = acts.find((a) => a.key === key) || (await store.get(`arch:${key}`));
    return redact({ registered: !!rec, activity: rec ? describe(rec, acts, s, clock(), rules) : null, site: s, hazards: HAZARDS, now: clock(), timezone: (await settings()).timezone, me: user?.id || null }, user);
  }

  async function register(key, input, user, { demo = false, fromJira = false } = {}) {
    await authorize(key, user, 'edit');
    const s = await site();
    const errors = validateActivity(input, s);
    if (errors.length) throw new ServiceError('INVALID', errors.join('; '));
    const now = clock();
    const existing = await read(key);
    const fields = { kind: input.kind, hazard: input.hazard, zoneId: input.zoneId, equipmentId: input.equipmentId || null, start: new Date(input.start).toISOString(), end: new Date(input.end).toISOString(), sopPageId: input.sopPageId || null };
    let summary = input.summary;
    try {
      summary = (await jira.getIssueSummary(key)) || summary;
    } catch {
      /* keep the summary we were given */
    }
    const name = user.name || (await userName(user.id));
    let rec;
    if (!existing) {
      rec = {
        key, summary: summary || key, ...fields,
        status: input.kind === 'permit' ? 'requested' : 'scheduled',
        requestedBy: user.id, requestedByName: name,
        acknowledged: [], notified: [], suspension: null, createdAt: now, demo,
        audit: [{ at: now, by: name, action: input.kind === 'permit' ? 'REQUESTED' : 'SCHEDULED', note: '' }],
      };
    } else {
      if (existing.kind !== fields.kind) throw new ServiceError('INVALID', 'Cannot change between permit and work order.');
      if (TERMINAL.includes(existing.status)) throw new ServiceError('BAD_STATE', `${key} is ${existing.status}.`);
      const moved = ['hazard', 'zoneId', 'equipmentId', 'start', 'end', 'sopPageId'].some((f) => (existing[f] ?? null) !== fields[f]);
      rec = { ...existing, ...fields, summary: summary || existing.summary };
      if (moved && existing.kind === 'permit' && ['approved', 'active', 'suspended'].includes(existing.status)) {
        // A changed permit is a new permit: the old approval covered different work. Lock state
        // stays: if locks are on, they are still on.
        if (existing.suspension?.stopConfirmed === false) throw new ServiceError('STOP_UNCONFIRMED', 'Confirm the stop-work order before changing this permit.');
        // Work that is signed on keeps going under the old approval while the change waits, so it
        // stays a live hazard over both windows and goes straight back to signed on when approved.
        const working = existing.status === 'active' || !!existing.stillWorking;
        rec = { ...rec, status: 'requested', approvedBy: null, approvedAt: null, acknowledged: [], notified: [], suspension: null, windowOpen: false, overrun: false,
          ...(working ? { stillWorking: true, start: iso(Math.min(ms(existing.start), ms(fields.start))), end: iso(Math.max(ms(existing.end), ms(fields.end))), wanted: { start: fields.start, end: fields.end } } : {}),
          audit: [...existing.audit, { at: now, by: name, action: working ? 'CHANGE_REQUESTED' : 'RESCHEDULED', note: working ? 'Work continues; change needs approval' : 'Details changed; re-approval required' }] };
      } else if (moved) {
        rec = { ...rec, audit: [...existing.audit, { at: now, by: name, action: 'UPDATED', note: 'Details changed' }] };
      }
    }
    await store.set(`act:${key}`, { ...rec, rev: (existing?.rev || 0) + 1 });
    // Jira fields are the record of where and when; keep them in step when the change came from here.
    if (!fromJira) {
      try {
        await jira.writeWork?.(key, rec);
      } catch (e) {
        console.warn(`field write ${key}: ${e.message}`);
        await syncFailed(key, e);
      }
    }
    if (!existing || stateOf(existing) !== stateOf(rec)) await mirror(rec);
    await monitor(); // a new or moved job can pull other permits right away
    return getIssue(key);
  }

  async function transition(key, user, action, fn) {
    await authorize(key, user, action);
    const rec = await getAct(key);
    let next;
    try {
      next = await fn(rec);
    } catch (e) {
      if (e instanceof life.LifecycleError) throw new ServiceError(e.code, e.message);
      throw e;
    }
    if (!(await save(next, rec.rev || 0))) throw new ServiceError('CONFLICT', 'Someone else changed this item. Reload and try again.');
    await monitor();
    return getIssue(key);
  }

  async function approve(key, user, acknowledge = []) {
    return transition(key, user, 'approve', async (rec) => {
      const { acts, s, rules } = await snapshot();
      const now = clock();
      let sopVersion = null;
      if (rec.sopPageId) {
        const v = await jira.getPageVersion(rec.sopPageId).catch(() => ({ error: true }));
        if (v.missing) throw new ServiceError('SOP_MISSING', 'The linked SOP page does not exist or is not accessible.');
        // Without a version to compare against, later SOP edits could never be caught.
        if (v.version == null) throw new ServiceError('SOP_UNREADABLE', 'Could not read the SOP version right now. Try again, or check Confluence access.');
        sopVersion = v.version;
      }
      return life.approve(rec, { by: user.id, byName: user.name || (await userName(user.id)), now, evaluation: evaluate(rec, acts, s, now, { rules }), acknowledge, sopVersion });
    });
  }

  const who = async (user) => ({ by: user.id, byName: user.name || (await userName(user.id)), now: clock() });
  async function signOn(key, user) {
    const view = await transition(key, user, 'edit', async (rec) => {
      const { acts, s, rules } = await snapshot();
      return life.signOn(rec, { ...(await who(user)), evaluation: evaluate(rec, acts, s, clock(), { rules }) });
    });
    // Signing on is the start: move the issue along so Jira and PermitLock agree.
    await Promise.resolve(jira.startWork?.(key)).catch((e) => console.warn(`start ${key}: ${e.message}`));
    return view;
  }
  async function applyLocks(key, user, points) {
    // One physical lock can only hold one isolation at a time.
    const inUse = new Map((await activities()).filter((r) => r.key !== key && r.locks === 'applied')
      .flatMap((r) => (r.isolation?.points || []).map((p) => [p.lockNo.toUpperCase(), r.key])));
    const clash = (points || []).find((p) => inUse.has(String(p.lockNo || '').trim().toUpperCase()));
    if (clash) throw new ServiceError('INVALID', `Lock ${clash.lockNo} is already fitted on ${inUse.get(String(clash.lockNo).trim().toUpperCase())}.`);
    const out = await transition(key, user, 'edit', async (rec) => life.applyLocks(rec, { ...(await who(user)), points }));
    const iso = out.activity.isolation;
    await jira.comment(key, [`🔒 PermitLock: isolation applied by ${iso.appliedByName}. Not yet verified: do not start work until a second person proves it dead.`,
      ...iso.points.map((p) => `• ${p.label}, lock ${p.lockNo}`)].join('\n')).catch(() => {});
    return out;
  }
  const verifyIsolation = (key, user, note) => transition(key, user, 'edit', async (rec) => life.verifyIsolation(rec, { ...(await who(user)), note }));
  const removeLocks = (key, user, note) => transition(key, user, 'edit', async (rec) => life.removeLocks(rec, { ...(await who(user)), note }));

  /** Isolation points to consider for a permit: its equipment and every supply route back to source. Suggestions only. */
  async function suggestIsolation(key, user) {
    await authorize(key, user, 'view');
    const rec = await getAct(key);
    const s = await site();
    const name = (id) => s.equipment.find((e) => e.id === id)?.name || id;
    if (!rec.equipmentId) return { points: [], note: 'Pick the equipment on this permit to get suggested isolation points.' };
    const up = [];
    const queue = [rec.equipmentId];
    while (queue.length) {
      const n = queue.shift();
      for (const e of s.edges) if (e.type === 'feeds' && e.to === n && !up.includes(e.from)) { up.push(e.from); queue.push(e.from); }
    }
    const points = [
      { equipmentId: rec.equipmentId, label: `${name(rec.equipmentId)}: main isolator` },
      ...up.slice(0, 1).map((id) => ({ equipmentId: id, label: `${name(id)}: outgoing feed to ${name(rec.equipmentId)}` })),
    ];
    // Isolating a feeder at its source also kills everything else it supplies.
    const alsoDead = up.length ? [...downstream(s, up[0], 'feeds')].filter((id) => id !== rec.equipmentId && s.equipment.some((e) => e.id === id)).map(name) : [];
    return {
      points,
      sources: up.map(name),
      note: `Supply route: ${[...up].reverse().map(name).concat(name(rec.equipmentId)).join(' → ')}. Check for other sources (A/B feeds, bypass, generator) and stored energy such as UPS batteries before you trust this list.`
        + (alsoDead.length ? ` Isolating at ${name(up[0])} itself would also cut ${alsoDead.join(', ')}: isolate the outgoing way only.` : ''),
    };
  }
  const handover = (key, user, { to, toName, note } = {}) => transition(key, user, 'edit', async (rec) => life.offerHandover(rec, { ...(await who(user)), to, toName: toName || (to && (await userName(to))), note }));
  const acceptHandover = (key, user) => transition(key, user, 'edit', async (rec) => life.acceptHandover(rec, await who(user)));
  const confirmStop = (key, user, note) => transition(key, user, 'edit', async (rec) => life.confirmStop(rec, { ...(await who(user)), note }));

  /**
   * Advisory: the earliest window of the same length with no BLOCK, counting requested permits
   * too so two planners are not sent to the same gap. Only the end times of whatever blocks are
   * tried as starts, so it takes a handful of evaluations.
   */
  async function nextSafeWindow({ key, hazard, zoneId, equipmentId, start, end }, user) {
    if (key) await authorize(key, user, 'view');
    const { acts, s, rules } = await snapshot();
    const now = clock();
    const base = key ? await getAct(key) : { key: '__plan__', hazard, zoneId, equipmentId: equipmentId || null, start, end };
    const dur = ms(base.end) - ms(base.start);
    const soft = acts.filter((a) => a.kind === 'permit' && a.status === 'requested' && a.key !== base.key);
    const all = [...acts, ...soft];
    const horizon = ms(now) + 14 * 24 * H;
    let at = Math.max(ms(base.start), ms(now));
    const assumes = new Set();
    for (let i = 0; i < 50 && at < horizon; i++) {
      const t = { ...base, start: iso(at), end: iso(at + dur) };
      const ev = evaluate(t, acts, s, now, { rules, soft });
      const blocks = ev.conflicts.filter((c) => c.severity === 'BLOCK');
      if (!blocks.length) {
        const note = assumes.size ? `Assumes the locks on ${[...assumes].join(', ')} come off by then.` : null;
        return redact({ advisory: true, start: t.start, end: t.end, verdict: ev.verdict, warnings: ev.conflicts, assumes: [...assumes], note }, user);
      }
      for (const c of blocks) if (all.find((a) => a.key === c.otherKey)?.locks === 'applied') assumes.add(c.otherKey);
      const ends = blocks.map((c) => endOf(all.find((a) => a.key === c.otherKey), now));
      const later = ends.filter((e) => Number.isFinite(e) && e > at);
      if (!later.length) {
        return redact({ advisory: true, start: null, reason: 'Blocked until locks are removed', blockedBy: blocks.map((c) => ({ otherKey: c.otherKey, otherSummary: c.otherSummary })) }, user);
      }
      at = Math.min(...later);
    }
    return { advisory: true, start: null, reason: 'No safe window in the next 14 days' };
  }

  async function close(key, user, note) {
    const out = await transition(key, user, 'edit', async (rec) => life.close(rec, { by: user.id, byName: user.name || (await userName(user.id)), now: clock(), note }));
    const rec = await read(key);
    if (rec?.kind === 'permit' && rec.status === 'closed') {
      await enqueue({ id: `PACK:${key}:${rec.audit.at(-1)?.at || clock()}`, type: 'SIGNED_OFF', key, summary: rec.summary, at: clock() });
      await flush({ [key]: rec });
    }
    return out;
  }

  /** The permit's whole story as plain text, kept on the Jira issue for audits. */
  function permitPack(r, timeZone = 'UTC') {
    const h = HAZARDS[r.hazard]?.label || r.hazard;
    const f = new Intl.DateTimeFormat('en-GB', { timeZone, dateStyle: 'medium', timeStyle: 'short' });
    const t = (x) => f.format(new Date(x));
    return [
      `🗂 PermitLock permit record: ${r.key}`,
      `Work: ${h} in ${r.zoneId}${r.equipmentId ? ` on ${r.equipmentId}` : ''}`,
      `Planned window: ${t(r.start)} to ${t(r.end)} (${timeZone})`,
      r.signedOnByName ? `Held by: ${r.signedOnByName}` : null,
      `Requested by: ${r.requestedByName || r.requestedBy}`,
      `Approved by: ${r.approvedByName || r.approvedBy || '—'}`,
      r.sopPageId ? `Procedure: Confluence page ${r.sopPageId}, version ${r.sopVersion ?? 'unknown'} at approval` : 'Procedure: none recorded',
      r.acknowledged?.length ? `Warnings acknowledged at approval: ${r.acknowledged.join(', ')}` : null,
      '',
      'Audit trail:',
      ...(r.audit || []).map((x) => `• ${t(x.at)}  ${x.action}  ${x.by}${x.note ? `: ${x.note}` : ''}`),
    ].filter((l) => l !== null).join('\n');
  }
  const cancel = (key, user, note) => transition(key, user, 'edit', async (rec) => life.cancel(rec, { by: user.id, byName: user.name || (await userName(user.id)), now: clock(), note }));

  /**
   * Reads where and when from the issue itself. PermitLock's Zone / Hazard / Work start / Work end
   * fields come first; plain labels (zone-dh1, hazard-hot-work) with the due date are the fallback,
   * so other teams' ordinary tickets count without anyone opening PermitLock.
   */
  async function ingest(key, f = {}) {
    const s = await site();
    const existing = await read(key);
    if (existing && TERMINAL.includes(existing.status)) return null;
    const label = (prefix) => (f.labels || []).map((l) => l.toLowerCase()).find((l) => l.startsWith(prefix))?.slice(prefix.length);
    const zoneId = (f.zoneId || label('zone-'))?.toUpperCase();
    const hazard = (f.hazard || label('hazard-'))?.toUpperCase().replace(/-/g, '_');
    const equipmentId = f.equipmentId ? f.equipmentId.toUpperCase() : null;
    if (!s.zones.some((z) => z.id === zoneId) || !HAZARDS[hazard]) return null;
    let start = f.start ? iso(f.start) : existing?.start || clock();
    let end = f.end ? iso(f.end) : f.duedate ? iso(`${f.duedate}T23:59:59`) : existing?.end || iso(ms(start) + 8 * H);
    if (ms(end) <= ms(start)) end = iso(ms(start) + 8 * H);
    if (existing && existing.zoneId === zoneId && existing.hazard === hazard && (existing.equipmentId || null) === equipmentId && existing.start === start && existing.end === end) return null;
    const kind = existing?.kind || 'workorder';
    return register(key, { kind, hazard, zoneId, equipmentId, start, end, summary: f.summary, sopPageId: existing?.sopPageId }, { id: 'jira', name: 'Jira fields', system: true }, { fromJira: true });
  }

  /** Jira status moved to "in progress": only a signed-on permit may be there; anything else goes back. */
  async function guardStart(key) {
    const rec = await read(key);
    if (rec?.kind !== 'permit' || rec.status === 'active' || rec.stillWorking) return false;
    // Comment only when Jira actually moved it, or every edit of a stuck issue would add another.
    if ((await jira.unstartWork?.(key)) === false) return false;
    await jira.comment(key, `PermitLock moved this back: work cannot start until the permit holder signs on in the PermitLock panel (permit is ${stateOf(rec)}).`);
    return true;
  }

  async function dismissSyncError(user) {
    await requireAdmin(user);
    await store.del('syncError');
  }

  /** Admin page: settings and the rule set with its history. */
  async function adminView(user) {
    await requireAdmin(user);
    return { settings: await settings(), rules: await ruleSet(), hazards: HAZARDS };
  }

  async function findUsers(query, user) {
    await requireAdmin(user);
    return String(query || '').trim().length < 2 ? [] : jira.findUsers(query);
  }

  async function saveSettings(input, user) {
    await requireAdmin(user);
    const next = { ...(await settings()) };
    if ('timezone' in input) {
      try {
        new Intl.DateTimeFormat('en-GB', { timeZone: input.timezone });
      } catch {
        throw new ServiceError('INVALID', `Unknown timezone: ${input.timezone}`);
      }
      next.timezone = input.timezone;
    }
    if ('escalationMinutes' in input) {
      const m = Number(input.escalationMinutes);
      if (!Number.isInteger(m) || m < 5 || m > 240) throw new ServiceError('INVALID', 'Escalation must be 5 to 240 minutes.');
      next.escalationMinutes = m;
    }
    if ('shiftLead' in input) {
      next.shiftLead = input.shiftLead || null;
      next.shiftLeadName = input.shiftLead ? input.shiftLeadName || (await userName(input.shiftLead)) : null;
    }
    await store.set('settings', next);
    return adminView(user);
  }

  /** Change rule severities. Every change is a new version with who, when and why; live work is re-checked at once. */
  async function saveRules({ changes = {}, note = '' }, user) {
    await requireAdmin(user);
    if (!note.trim()) throw new ServiceError('INVALID', 'Say why the rules are changing; it goes in the rule history.');
    const rs = await ruleSet();
    const diff = [];
    const rules = rs.rules.map((r) => {
      const sev = changes[r.id];
      if (!sev || sev === r.severity) return r;
      if (!['BLOCK', 'WARN', 'OFF'].includes(sev)) throw new ServiceError('INVALID', `Bad severity for ${r.id}: ${sev}`);
      diff.push({ id: r.id, from: r.severity, to: sev });
      return { ...r, severity: sev };
    });
    if (!diff.length) throw new ServiceError('INVALID', 'Nothing changed.');
    const version = rs.version + 1;
    const by = user.name || (await userName(user.id));
    await store.set('rules', { version, rules, history: [...rs.history, { version, at: clock(), by, note: note.trim(), diff }] });
    await monitor();
    return adminView(user);
  }

  /**
   * A building or fire system reports a condition (e.g. sprinklers impaired in DH1). It becomes live
   * work on the site picture until the same source reports it cleared. Same source+target+hazard = same record.
   */
  async function signal(input = {}) {
    const s = await site();
    const hazard = String(input.hazard || '').toUpperCase().replace(/-/g, '_');
    const target = String(input.target || '').toUpperCase();
    const source = String(input.source || '').trim();
    if (!source || source.length > 60) throw new ServiceError('INVALID', 'source is required (max 60 characters).');
    if (!HAZARDS[hazard]) throw new ServiceError('INVALID', `Unknown hazard: ${input.hazard}`);
    const equip = (s.equipment || []).find((e) => e.id === target);
    const zoneId = equip ? equip.zoneId : s.zones.some((z) => z.id === target) ? target : null;
    if (!zoneId) throw new ServiceError('INVALID', `Unknown zone or equipment: ${input.target}`);
    const slug = (x) => x.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');
    const key = `SIG-${slug(source)}-${target}-${hazard}`;
    const now = clock();
    const existing = await store.get(`act:${key}`);
    if (input.cleared) {
      if (!existing) return { key, status: 'not-active' };
      await save({ ...existing, status: 'done', end: now, audit: [...existing.audit, { at: now, by: source, action: 'CLEARED', note: String(input.note || '').slice(0, 300) }] }, existing.rev || 0);
      await monitor();
      return { key, status: 'cleared' };
    }
    // Open-ended until cleared: each report extends it; a source that goes quiet lapses after a day.
    const start = existing?.start || (input.start ? input.start : now);
    if (Number.isNaN(ms(start)) || (input.end && Number.isNaN(ms(input.end)))) throw new ServiceError('INVALID', 'start and end must be ISO 8601 dates.');
    const end = input.end ? iso(input.end) : iso(Math.max(ms(start), ms(now)) + 24 * H);
    if (ms(end) <= ms(start)) throw new ServiceError('INVALID', 'end must be after start.');
    const rec = {
      ...(existing || { key, kind: 'workorder', status: 'scheduled', signal: true, source, requestedBy: source, requestedByName: source, acknowledged: [], notified: [], suspension: null, createdAt: now, audit: [{ at: now, by: source, action: 'SIGNALLED', note: '' }] }),
      hazard, zoneId, equipmentId: equip ? equip.id : null,
      start: iso(start), end,
      summary: String(input.summary || `${HAZARDS[hazard].label} reported by ${source}`).slice(0, 200),
    };
    await save(rec, existing ? existing.rev || 0 : undefined);
    await syncOk('building signal');
    await monitor();
    return { key, status: existing ? 'updated' : 'active' };
  }

  /** Hypothetical check: "is zone X safe for hazard Y between A and B?" */
  async function checkZone({ zoneId, hazard, start, end }, user) {
    const s = await site();
    const now = clock();
    const startIso = start || now;
    const endIso = end || new Date(ms(startIso) + 4 * H).toISOString();
    const errors = validateActivity({ kind: 'permit', hazard, zoneId, start: startIso, end: endIso }, s);
    if (errors.length) throw new ServiceError('INVALID', errors.join('; '));
    const { acts, rules } = await snapshot();
    const ev = evaluate({ key: '__check__', hazard, zoneId, start: startIso, end: endIso }, acts, s, now, { rules });
    const zone = s.zones.find((z) => z.id === zoneId);
    const busy = acts.filter((a) => isLiveHazard(a) && a.zoneId === zoneId && ms(a.start) < ms(endIso) && ms(startIso) < ms(a.end));
    return redact({
      zone: { id: zoneId, name: zone.name }, hazard, hazardLabel: HAZARDS[hazard].label, start: startIso, end: endIso,
      verdict: ev.verdict, conflicts: ev.conflicts,
      otherWorkInZone: busy.map((a) => ({ key: a.key, summary: a.summary, hazard: a.hazard, status: a.status, start: a.start, end: a.end })),
    }, user);
  }

  async function board(at, user) {
    await monitorIfStale();
    const now = clock();
    const { acts, s, rules } = await snapshot();
    const atIso = at || now;
    const t = ms(atIso);
    const visible = acts.filter((a) => ms(a.end) > ms(now) - 24 * H || !TERMINAL.includes(a.status));
    const items = visible.map((a) => describe(a, acts, s, now, rules));
    const zones = s.zones.map((z) => {
      const here = items.filter((a) => a.zoneId === z.id && ms(a.start) <= t && (t < ms(a.end) || a.locks === 'applied') && !TERMINAL.includes(a.status));
      const hits = items.flatMap((a) => (a.zoneId === z.id ? a.conflicts : [])).filter((c) => ms(c.window.start) <= t && (c.window.end === null || t < ms(c.window.end)));
      const suspended = here.some((a) => a.status === 'suspended');
      const state = hits.some((c) => c.severity === 'BLOCK') || suspended ? 'block' : hits.length ? 'warn' : here.length ? 'work' : 'idle';
      return { ...z, state, work: here.map((a) => a.key), locked: here.some((a) => a.locks === 'applied') };
    });
    const seen = new Set();
    const upcoming = [];
    for (const a of items) {
      for (const c of a.conflicts) {
        const pair = [a.key, c.otherKey].sort().join('|') + c.ruleId;
        if (seen.has(pair) || (c.window.end !== null && ms(c.window.end) <= ms(now))) continue;
        seen.add(pair);
        upcoming.push({ ...c, key: a.key, summary: a.summary });
      }
    }
    upcoming.sort((x, y) => ms(x.window.start) - ms(y.window.start));
    return redact({ now, at: atIso, site: s, hazards: HAZARDS, rules: (await ruleSet()).rules, items, zones, upcoming, alerts: await alerts(), syncError: await store.get('syncError'), timezone: (await settings()).timezone, me: user?.id || null }, user);
  }

  /** Create the demo scenario as real issues. Only over an empty store or earlier demo data. */
  async function seedDemo({ withSop = false } = {}, user) {
    await requireAdmin(user);
    // Live real work blocks the demo. Finished real work is history: kept, never wiped.
    const live = (await store.list('act:')).filter((e) => !e.value.demo && !TERMINAL.includes(e.value.status));
    if (live.length) {
      throw new ServiceError('NOT_DEMO', `PermitLock already tracks real work on this site (${live.map((e) => e.value.key).slice(0, 5).join(', ')}), so the demo will not reset it.`);
    }
    // In parallel: resolvers are cut off after 25 seconds.
    const old = [...await store.list('act:'), ...await store.list('arch:')].filter((e) => e.value.demo);
    await Promise.all(old.map(async (e) => {
      // Resolve the old demo ticket in Jira so resets don't pile up open issues.
      if (!e.value.signal) await jira.finishWork?.(e.value.key).catch(() => {});
      await store.del(e.key);
    }));
    for (const prefix of ['alert:', 'fx:', 'out:']) await Promise.all((await store.list(prefix)).map((e) => store.del(e.key)));
    const now = clock();
    const s = await site();
    const acts = [];
    for (const item of demoBaseline(now, (await settings()).timezone)) {
      const key = await jira.createIssue({ summary: item.summary, description: `${item.kind === 'permit' ? 'Permit to work' : 'Work order'} created by the PermitLock demo.` });
      let rec = {
        key, summary: item.summary, kind: item.kind, hazard: item.hazard, zoneId: item.zoneId, equipmentId: item.equipmentId || null, start: item.start, end: item.end,
        sopPageId: withSop && item.sop ? item.sop : null, status: item.kind === 'permit' ? 'requested' : 'scheduled',
        requestedBy: item.requester.id, requestedByName: item.requester.name, acknowledged: [], notified: [], suspension: null, createdAt: now, demo: true,
        audit: [{ at: item.close ? iso(ms(item.start) - 20 * 60_000) : now, by: item.requester.name, action: item.kind === 'permit' ? 'REQUESTED' : 'SCHEDULED', note: 'Demo data' }],
      };
      if (item.approver) {
        let sopVersion = null;
        if (rec.sopPageId) sopVersion = (await jira.getPageVersion(rec.sopPageId).catch(() => ({}))).version ?? null;
        const at = item.close ? item.start : now; // a job already signed off happened at its own time
        rec = life.approve(rec, { by: item.approver.id, byName: item.approver.name, now: at, evaluation: evaluate(rec, acts, s, at), acknowledge: [], sopVersion });
        if (item.signOn) rec = life.signOn(rec, { by: item.requester.id, byName: item.requester.name, now: at, evaluation: evaluate(rec, acts, s, at) });
        if (item.locks) rec = life.applyLocks(rec, { by: item.requester.id, byName: item.requester.name, now, points: item.locks });
        if (item.handover) rec = life.offerHandover(rec, { by: item.requester.id, byName: item.requester.name, now, to: item.handover.to.id, toName: item.handover.to.name, note: item.handover.note });
        if (item.close) {
          // Signed off earlier today: back-date the steps so the audit trail reads like a real shift.
          rec = life.close(rec, { by: item.requester.id, byName: item.requester.name, now: item.end, note: item.close });
          await enqueue({ id: `PACK:${key}:${item.end}`, type: 'SIGNED_OFF', key, summary: rec.summary, at: now });
        }
      }
      acts.push(rec);
      await store.set(`act:${key}`, { ...rec, rev: 1 });
    }
    const sig = await signal(DEMO_SIGNAL);
    const sigRec = await store.get(`act:${sig.key}`);
    if (sigRec) await store.set(`act:${sig.key}`, { ...sigRec, demo: true });
    await monitor();
    await flush(Object.fromEntries(acts.map((a) => [a.key, a])));
    // Put the demo into Jira itself: fields, state property (JQL, Confluence), and In Progress for signed-on work.
    await Promise.all(acts.map(async (a) => {
      const rec = (await read(a.key)) || a;
      await jira.writeWork?.(rec.key, rec).catch((e) => syncFailed(rec.key, e));
      await mirror(rec);
      if (rec.status === 'active') await jira.startWork?.(rec.key).catch(() => {});
      if (rec.status === 'closed') await jira.finishWork?.(rec.key).catch(() => {});
    }));
    return board();
  }

  /** Make one scripted site change happen: creates a real work order. */
  async function simulate(eventKey, user) {
    await requireAdmin(user);
    const def = DEMO_EVENTS[eventKey];
    if (!def) throw new ServiceError('INVALID', `Unknown demo event: ${eventKey}`);
    const item = def.build(clock(), (await settings()).timezone);
    const key = await jira.createIssue({ summary: item.summary, description: 'Work order created by the PermitLock demo.' });
    await register(key, item, { ...item.requester, system: true }, { demo: true });
    return board(undefined, user);
  }

  /** Write the state field on every live record (after field ids are first learned). */
  async function resyncStates() {
    // In parallel: resolvers have a short time limit and a serial pass gets cut off on bigger sites.
    await Promise.all((await activities()).filter((r) => !r.signal).map(mirror));
  }

  return { dismissSyncError, resyncStates, signal, adminView, findUsers, saveSettings, saveRules, syncFailed, guardStart, board, redact, ingest, read, stateOf, getIssue, register, approve, signOn, applyLocks, verifyIsolation, removeLocks, suggestIsolation, confirmStop, handover, acceptHandover, nextSafeWindow, close, cancel, checkZone, monitor, flush, seedDemo, simulate, alerts, site, settings, activities };
}
