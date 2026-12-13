import { HAZARDS, RULES } from './catalog.js';
import { DEFAULT_SITE } from './site.js';
import { evaluate, validateActivity, ms, isLiveHazard } from './engine.js';
import * as life from './lifecycle.js';
import { runMonitor } from './monitor.js';
import { demoBaseline, DEMO_EVENTS } from './demo.js';

const H = 3600_000;
const TERMINAL = ['closed', 'expired', 'cancelled', 'done'];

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
    const visible = user.id ? await jira.visibleKeys([...keys], user) : [];
    const hidden = new Set([...keys].filter((k) => !visible.includes(k)));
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
    return true;
  }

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

  // Delivers an event once when monitor runs happen one after another.
  // shortcut: the fx: claim is check-then-set, so two runs in the same instant (issue event +
  // schedule) can both deliver; upgrade to a conditional KVS transaction if duplicates show up.
  async function deliver(event, actsByKey) {
    if (await store.get(`fx:${event.id}`)) return;
    await store.set(`fx:${event.id}`, event.at);
    const failures = [];
    const attempt = async (what, fn) => {
      try {
        await fn();
      } catch (e) {
        failures.push(`${what}: ${e.message}`);
      }
    };
    const lines = (event.conflicts || []).map((c) => `• ${c.otherKey} — ${c.otherSummary} (${c.relation === 'same' ? 'same zone' : c.relation === 'adjacent' ? 'adjacent zone' : 'on site'}). ${c.reason} [${c.ref}]`);
    if (event.type === 'SUSPENDED') {
      const rec = actsByKey[event.key];
      const head = event.wasActive ? '⛔ STOP WORK — PermitLock suspended this permit while work was in progress.' : '⛔ PermitLock suspended this permit.';
      const body = [head, rec?.suspension?.reason || event.message, ...lines, 'Make the work area safe. The permit needs re-approval before work can resume.'].join('\n');
      await attempt('comment', () => jira.comment(event.key, body));
      await attempt('label', () => jira.addLabel(event.key, 'permit-suspended'));
      await attempt('notify', () => jira.notify(event.key, `STOP WORK: permit ${event.key} suspended`, body));
      for (const other of event.causedBy || []) {
        await attempt(`comment ${other}`, () => jira.comment(other, `⚠ PermitLock: this work conflicts with permit ${event.key} (${event.summary}), which has been suspended. Coordinate with the permit holder before starting.`));
      }
    } else if (event.type === 'NEW_WARNING') {
      await attempt('comment', () => jira.comment(event.key, ['⚠ PermitLock: new warning on this permit.', ...lines].join('\n')));
    }
    await pushAlert(event, failures.length ? { ok: false, failures } : { ok: true });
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
    const [acts, s] = await Promise.all([activities(), site()]);
    const { changed, events } = runMonitor(acts, s, now, await sopStatusFor(acts));
    const byKey = Object.fromEntries(acts.map((a) => [a.key, a]));
    const skipped = new Set();
    for (const rec of changed) {
      if (!(await save(rec, byKey[rec.key].rev || 0))) skipped.add(rec.key);
    }
    for (const rec of changed) byKey[rec.key] = rec;
    const delivered = events.filter((e) => !skipped.has(e.key));
    for (const e of delivered) await deliver(e, byKey);
    return delivered;
  }

  // Screens refresh every few seconds; a full pass at most once a minute is enough for them.
  // Triggers and every write still run the monitor straight away.
  async function monitorIfStale() {
    const last = await store.get('monitor:last');
    if (!last || ms(clock()) - ms(last) >= 60_000) await monitor();
  }

  function describe(rec, acts, s, now) {
    const live = !TERMINAL.includes(rec.status);
    const ev = live ? evaluate(rec, acts, s, now) : { verdict: 'CLEAR', conflicts: [] };
    return {
      ...rec,
      hazardLabel: HAZARDS[rec.hazard]?.label || rec.hazard,
      zoneName: s.zones.find((z) => z.id === rec.zoneId)?.name || rec.zoneId,
      verdict: ev.verdict,
      conflicts: ev.conflicts,
      causedSuspensionOf: acts.filter((p) => p.status === 'suspended' && p.suspension?.conflicts?.some((c) => c.otherKey === rec.key)).map((p) => ({ key: p.key, summary: p.summary })),
      // conflicts against requested permits too, so planners see collisions early
      pending: live ? evaluate(rec, acts.filter((a) => a.kind === 'permit' && a.status === 'requested'), s, now).conflicts.map((c) => ({ ...c, pending: true })) : [],
    };
  }

  async function getIssue(key, user) {
    await authorize(key, user, 'view');
    await monitorIfStale();
    const [acts, s] = await Promise.all([activities(), site()]);
    const rec = acts.find((a) => a.key === key) || (await store.get(`arch:${key}`));
    return redact({ registered: !!rec, activity: rec ? describe(rec, acts, s, clock()) : null, site: s, hazards: HAZARDS, now: clock() }, user);
  }

  async function register(key, input, user, { demo = false, auto = false } = {}) {
    await authorize(key, user, 'edit');
    const s = await site();
    const errors = validateActivity(input, s);
    if (errors.length) throw new ServiceError('INVALID', errors.join('; '));
    const now = clock();
    const existing = await read(key);
    const fields = { kind: input.kind, hazard: input.hazard, zoneId: input.zoneId, start: new Date(input.start).toISOString(), end: new Date(input.end).toISOString(), sopPageId: input.sopPageId || null };
    let summary = input.summary;
    try {
      summary = (await jira.getIssueSummary(key)) || summary;
    } catch {
      /* keep the summary we were given */
    }
    let rec;
    if (!existing) {
      rec = {
        key, summary: summary || key, ...fields,
        status: input.kind === 'permit' ? 'requested' : 'scheduled',
        requestedBy: user.id, requestedByName: user.name || (await userName(user.id)),
        acknowledged: [], notified: [], suspension: null, createdAt: now, demo, auto,
        audit: [{ at: now, by: user.name || user.id, action: input.kind === 'permit' ? 'REQUESTED' : 'SCHEDULED', note: '' }],
      };
    } else {
      if (existing.kind !== fields.kind) throw new ServiceError('INVALID', 'Cannot change between permit and work order.');
      if (TERMINAL.includes(existing.status)) throw new ServiceError('BAD_STATE', `${key} is ${existing.status}.`);
      const moved = ['hazard', 'zoneId', 'start', 'end', 'sopPageId'].some((f) => existing[f] !== fields[f]);
      rec = { ...existing, ...fields, summary: summary || existing.summary };
      if (moved && existing.kind === 'permit' && ['approved', 'active', 'suspended'].includes(existing.status)) {
        // A changed permit is a new permit: the old approval covered different work.
        rec = { ...rec, status: 'requested', approvedBy: null, approvedAt: null, acknowledged: [], notified: [], suspension: null,
          audit: [...existing.audit, { at: now, by: user.name || user.id, action: 'RESCHEDULED', note: 'Details changed; re-approval required' }] };
      } else if (moved) {
        rec = { ...rec, audit: [...existing.audit, { at: now, by: user.name || user.id, action: 'UPDATED', note: 'Details changed' }] };
      }
    }
    await store.set(`act:${key}`, { ...rec, rev: (existing?.rev || 0) + 1 });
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
      const [acts, s] = await Promise.all([activities(), site()]);
      const now = clock();
      let sopVersion = null;
      if (rec.sopPageId) {
        const v = await jira.getPageVersion(rec.sopPageId).catch(() => ({ error: true }));
        if (v.missing) throw new ServiceError('SOP_MISSING', 'The linked SOP page does not exist or is not accessible.');
        // Without a version to compare against, later SOP edits could never be caught.
        if (v.version == null) throw new ServiceError('SOP_UNREADABLE', 'Could not read the SOP version right now. Try again, or check Confluence access.');
        sopVersion = v.version;
      }
      return life.approve(rec, { by: user.id, byName: user.name || (await userName(user.id)), now, evaluation: evaluate(rec, acts, s, now), acknowledge, sopVersion });
    });
  }

  const close = (key, user, note) => transition(key, user, 'edit', async (rec) => life.close(rec, { by: user.id, byName: user.name || (await userName(user.id)), now: clock(), note }));
  const cancel = (key, user, note) => transition(key, user, 'edit', async (rec) => life.cancel(rec, { by: user.id, byName: user.name || (await userName(user.id)), now: clock(), note }));

  /**
   * Picks up an ordinary Jira issue labelled zone-<ID> and hazard-<type> (e.g. zone-dh1,
   * hazard-fire-suppression-impairment) as a work order, so other teams' tickets count without
   * anyone opening PermitLock. Records registered in the panel are left alone.
   */
  async function ingest(key, { labels = [], duedate = null, summary } = {}) {
    const s = await site();
    const find = (prefix) => labels.map((l) => l.toLowerCase()).find((l) => l.startsWith(prefix))?.slice(prefix.length);
    const zoneId = find('zone-')?.toUpperCase();
    const hazard = find('hazard-')?.toUpperCase().replace(/-/g, '_');
    if (!s.zones.some((z) => z.id === zoneId) || !HAZARDS[hazard]) return null;
    const existing = await read(key);
    if (existing && (!existing.auto || TERMINAL.includes(existing.status))) return null;
    // shortcut: the window runs from first sight to the end of the due date (or 8 h); read a
    // start-date field if sites need to book labelled work days ahead.
    const start = existing?.start || clock();
    let end = duedate ? new Date(`${duedate}T23:59:59`).toISOString() : existing?.end || new Date(ms(start) + 8 * H).toISOString();
    if (ms(end) <= ms(start)) end = new Date(ms(start) + 8 * H).toISOString();
    if (existing && existing.zoneId === zoneId && existing.hazard === hazard && existing.end === end) return null;
    return register(key, { kind: 'workorder', hazard, zoneId, start, end, summary }, { id: 'jira', name: 'Jira labels', system: true }, { auto: true });
  }

  /** Hypothetical check: "is zone X safe for hazard Y between A and B?" */
  async function checkZone({ zoneId, hazard, start, end }, user) {
    const s = await site();
    const now = clock();
    const startIso = start || now;
    const endIso = end || new Date(ms(startIso) + 4 * H).toISOString();
    const errors = validateActivity({ kind: 'permit', hazard, zoneId, start: startIso, end: endIso }, s);
    if (errors.length) throw new ServiceError('INVALID', errors.join('; '));
    const acts = await activities();
    const ev = evaluate({ key: '__check__', hazard, zoneId, start: startIso, end: endIso }, acts, s, now);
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
    const [acts, s] = await Promise.all([activities(), site()]);
    const atIso = at || now;
    const t = ms(atIso);
    const visible = acts.filter((a) => ms(a.end) > ms(now) - 24 * H || !TERMINAL.includes(a.status));
    const items = visible.map((a) => describe(a, acts, s, now));
    const zones = s.zones.map((z) => {
      const here = items.filter((a) => a.zoneId === z.id && ms(a.start) <= t && t < ms(a.end) && !TERMINAL.includes(a.status));
      const hits = items.flatMap((a) => (a.zoneId === z.id ? a.conflicts : [])).filter((c) => ms(c.window.start) <= t && t < ms(c.window.end));
      const suspended = here.some((a) => a.status === 'suspended');
      const state = hits.some((c) => c.severity === 'BLOCK') || suspended ? 'block' : hits.length ? 'warn' : here.length ? 'work' : 'idle';
      return { ...z, state, work: here.map((a) => a.key) };
    });
    const seen = new Set();
    const upcoming = [];
    for (const a of items) {
      for (const c of a.conflicts) {
        const pair = [a.key, c.otherKey].sort().join('|') + c.ruleId;
        if (seen.has(pair) || ms(c.window.end) <= ms(now)) continue;
        seen.add(pair);
        upcoming.push({ ...c, key: a.key, summary: a.summary });
      }
    }
    upcoming.sort((x, y) => ms(x.window.start) - ms(y.window.start));
    return redact({ now, at: atIso, site: s, hazards: HAZARDS, rules: RULES, items, zones, upcoming, alerts: await alerts() }, user);
  }

  /** Create the demo scenario as real issues. Only over an empty store or earlier demo data. */
  async function seedDemo({ withSop = false } = {}, user) {
    await requireAdmin(user);
    const tracked = [...(await store.list('act:')), ...(await store.list('arch:'))];
    if (tracked.some((e) => !e.value.demo)) {
      throw new ServiceError('NOT_DEMO', 'PermitLock already tracks real work on this site, so the demo will not reset it.');
    }
    for (const prefix of ['act:', 'arch:', 'alert:', 'fx:']) {
      for (const e of await store.list(prefix)) await store.del(e.key);
    }
    const now = clock();
    const s = await site();
    const acts = [];
    for (const item of demoBaseline(now)) {
      const key = await jira.createIssue({ summary: item.summary, description: `${item.kind === 'permit' ? 'Permit to work' : 'Work order'} created by the PermitLock demo.` });
      let rec = {
        key, summary: item.summary, kind: item.kind, hazard: item.hazard, zoneId: item.zoneId, start: item.start, end: item.end,
        sopPageId: withSop && item.sop ? item.sop : null, status: item.kind === 'permit' ? 'requested' : 'scheduled',
        requestedBy: item.requester.id, requestedByName: item.requester.name, acknowledged: [], notified: [], suspension: null, createdAt: now, demo: true,
        audit: [{ at: now, by: item.requester.name, action: item.kind === 'permit' ? 'REQUESTED' : 'SCHEDULED', note: 'Demo data' }],
      };
      if (item.approver) {
        let sopVersion = null;
        if (rec.sopPageId) sopVersion = (await jira.getPageVersion(rec.sopPageId).catch(() => ({}))).version ?? null;
        rec = life.approve(rec, { by: item.approver.id, byName: item.approver.name, now, evaluation: evaluate(rec, acts, s, now), acknowledge: [], sopVersion });
      }
      acts.push(rec);
      await store.set(`act:${key}`, { ...rec, rev: 1 });
    }
    await monitor();
    return board();
  }

  /** Make one scripted site change happen: creates a real work order. */
  async function simulate(eventKey, user) {
    await requireAdmin(user);
    const def = DEMO_EVENTS[eventKey];
    if (!def) throw new ServiceError('INVALID', `Unknown demo event: ${eventKey}`);
    const item = def.build(clock());
    const key = await jira.createIssue({ summary: item.summary, description: 'Work order created by the PermitLock demo.' });
    await register(key, item, { ...item.requester, system: true }, { demo: true });
    return board(undefined, user);
  }

  return { board, redact, ingest, getIssue, register, approve, close, cancel, checkZone, monitor, seedDemo, simulate, alerts, site, activities };
}
