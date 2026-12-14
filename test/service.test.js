import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createService } from '../src/core/service.js';
import { memoryStore, fakeJira } from '../src/core/memory.js';
import { runMonitor } from '../src/core/monitor.js';
import { DEFAULT_SITE } from '../src/core/site.js';

const H = 3600_000;
function setup(start = Date.UTC(2026, 11, 15, 9, 30)) {
  let now = start;
  const jira = fakeJira();
  const store = memoryStore();
  const svc = createService({ store, jira, clock: () => new Date(now).toISOString() });
  return { svc, jira, store, advance: (h) => (now += h * H), at: (h) => new Date(start + h * H).toISOString() };
}
const ravi = { id: 'u:ravi', name: 'Ravi' };
const priya = { id: 'u:priya', name: 'Priya' };
const fire = { id: 'u:fire', name: 'Fire team' };

async function activeHotWork(t) {
  const key = await t.jira.createIssue({ summary: 'Weld brackets' });
  await t.svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: t.at(-0.5), end: t.at(5) }, ravi);
  assert.equal((await t.svc.approve(key, priya)).activity.status, 'approved');
  assert.equal((await t.svc.signOn(key, ravi)).activity.status, 'active');
  return key;
}

test('requester cannot approve their own permit', async () => {
  const t = setup();
  const key = await t.jira.createIssue({ summary: 'x' });
  await t.svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: t.at(1), end: t.at(2) }, ravi);
  await assert.rejects(t.svc.approve(key, ravi), { code: 'SELF_APPROVAL' });
});

test('a blocked permit cannot be approved; warnings need acknowledging', async () => {
  const t = setup();
  const wo = await t.jira.createIssue({ summary: 'floor' });
  await t.svc.register(wo, { kind: 'workorder', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', zoneId: 'DH1', start: t.at(1), end: t.at(3) }, fire);
  const p = await t.jira.createIssue({ summary: 'hot' });
  await t.svc.register(p, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: t.at(2), end: t.at(4) }, ravi);
  await assert.rejects(t.svc.approve(p, priya), { code: 'BLOCKED' });

  const tiles = await t.jira.createIssue({ summary: 'tiles' });
  await t.svc.register(tiles, { kind: 'workorder', hazard: 'RAISED_FLOOR_WORK', zoneId: 'DH2', start: t.at(1), end: t.at(3) }, fire);
  const ladder = await t.jira.createIssue({ summary: 'ladder' });
  const v = await t.svc.register(ladder, { kind: 'permit', hazard: 'WORK_AT_HEIGHT', zoneId: 'DH2', start: t.at(2), end: t.at(4) }, ravi);
  assert.equal(v.activity.verdict, 'WARN');
  await assert.rejects(t.svc.approve(ladder, priya), { code: 'UNACKNOWLEDGED' });
  const ok = await t.svc.approve(ladder, priya, v.activity.conflicts.map((c) => c.id));
  assert.equal(ok.activity.status, 'approved');
});

test('LIVE REVOCATION: new conflicting work suspends an active permit and alerts people', async () => {
  const t = setup();
  const key = await activeHotWork(t);
  t.advance(2);
  const wo = await t.jira.createIssue({ summary: 'Isolate sprinklers' });
  await t.svc.register(wo, { kind: 'workorder', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', zoneId: 'DH1', start: t.at(2.5), end: t.at(4) }, fire);

  const rec = (await t.svc.getIssue(key)).activity;
  assert.equal(rec.status, 'suspended');
  assert.match(rec.suspension.reason, new RegExp(wo));
  assert.ok(t.jira.issues.get(key).labels.includes('permit-suspended'));
  assert.match(t.jira.issues.get(key).comments[0], /STOP WORK/);
  assert.equal(t.jira.issues.get(key).notifications.length, 1);
  assert.match(t.jira.issues.get(wo).comments[0], new RegExp(key));
  const alerts = await t.svc.alerts();
  assert.equal(alerts.filter((a) => a.type === 'SUSPENDED').length, 1);
});

test('alerts are delivered once even when the monitor runs repeatedly', async () => {
  const t = setup();
  const key = await activeHotWork(t);
  const wo = await t.jira.createIssue({ summary: 'Isolate sprinklers' });
  await t.svc.register(wo, { kind: 'workorder', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', zoneId: 'DH1', start: t.at(1), end: t.at(2) }, fire);
  await t.svc.monitor();
  await t.svc.monitor();
  await t.svc.board();
  assert.equal(t.jira.issues.get(key).notifications.length, 1);
});

test('TIME-AWARE: a booking days ahead suspends a future approved permit', async () => {
  const t = setup();
  const chiller = await t.jira.createIssue({ summary: 'Chiller overhaul' });
  await t.svc.register(chiller, { kind: 'permit', hazard: 'COOLING_SHUTDOWN', zoneId: 'CHL', start: t.at(52), end: t.at(56) }, ravi);
  assert.equal((await t.svc.approve(chiller, priya)).activity.status, 'approved');
  const gen = await t.jira.createIssue({ summary: 'Gen test' });
  const v = await t.svc.register(gen, { kind: 'workorder', hazard: 'GENERATOR_TEST', zoneId: 'GEN', start: t.at(54), end: t.at(55) }, fire);
  assert.deepEqual(v.activity.causedSuspensionOf.map((x) => x.key), [chiller]);
  assert.equal((await t.svc.getIssue(chiller)).activity.status, 'suspended');
});

test('suspended permit can be re-approved once the conflict is gone, not before', async () => {
  const t = setup();
  const key = await activeHotWork(t);
  const wo = await t.jira.createIssue({ summary: 'Isolate sprinklers' });
  await t.svc.register(wo, { kind: 'workorder', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', zoneId: 'DH1', start: t.at(0), end: t.at(1) }, fire);
  await assert.rejects(t.svc.approve(key, priya), { code: 'STOP_UNCONFIRMED' });
  await t.svc.confirmStop(key, ravi);
  await assert.rejects(t.svc.approve(key, priya), { code: 'BLOCKED' });
  t.advance(1.5); // impairment window over
  const v = await t.svc.approve(key, priya);
  assert.equal(v.activity.status, 'approved');
  assert.deepEqual(v.activity.audit.map((a) => a.action), ['REQUESTED', 'APPROVED', 'SIGNED_ON', 'SUSPENDED', 'STOP_CONFIRMED', 'APPROVED']);
});

test('work starts only when the holder signs on; unsigned permits lapse, signed-on ones overrun', async () => {
  const t = setup();
  const a = await t.jira.createIssue({ summary: 'never started' });
  const b = await t.jira.createIssue({ summary: 'started' });
  for (const k of [a, b]) {
    await t.svc.register(k, { kind: 'permit', hazard: 'INSPECTION', zoneId: 'ERA', start: t.at(1), end: t.at(3) }, ravi);
    await t.svc.approve(k, priya);
  }
  await assert.rejects(t.svc.signOn(b, ravi), { code: 'OUTSIDE_WINDOW' });
  t.advance(1.1);
  await t.svc.monitor();
  assert.equal((await t.svc.getIssue(a)).activity.status, 'approved', 'window open does not start work');
  await t.svc.signOn(b, ravi);
  t.advance(2);
  await t.svc.monitor();
  assert.equal((await t.svc.getIssue(a)).activity.status, 'expired');
  const started = (await t.svc.getIssue(b)).activity;
  assert.equal(started.status, 'active');
  assert.equal(started.overrun, true);
  assert.match(t.jira.issues.get(b).comments.at(-1), /still signed on/);
});

test('SOP revised after approval suspends the permit', async () => {
  const t = setup();
  const key = await t.jira.createIssue({ summary: 'hot' });
  await t.svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: t.at(0), end: t.at(4), sopPageId: 'hot-work' }, ravi);
  assert.equal((await t.svc.approve(key, priya)).activity.sopVersion, 3);
  t.jira.revisePage('hot-work');
  await t.svc.monitor();
  const rec = (await t.svc.getIssue(key)).activity;
  assert.equal(rec.status, 'suspended');
  assert.match(rec.suspension.reason, /v3 → v4/);
});

test('editing a ready (not signed on) permit sends it back for approval', async () => {
  const t = setup();
  const key = await t.jira.createIssue({ summary: 'hot' });
  await t.svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: t.at(1), end: t.at(5) }, ravi);
  await t.svc.approve(key, priya);
  const v = await t.svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH2', start: t.at(1), end: t.at(5) }, ravi);
  assert.equal(v.activity.status, 'requested');
  assert.equal(v.activity.audit.at(-1).action, 'RESCHEDULED');
});

test('EXTEND: work running late stays a live hazard until the extension is decided', async () => {
  const t = setup();
  const key = await activeHotWork(t); // DH1, until +5h
  const v = await t.svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: t.at(-0.5), end: t.at(7) }, ravi);
  assert.equal(v.activity.status, 'requested');
  assert.equal(v.activity.audit.at(-1).action, 'CHANGE_REQUESTED');
  // Other work is still checked against the welding, including the extra two hours.
  const c = await t.svc.checkZone({ zoneId: 'DH1', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', start: t.at(6), end: t.at(6.5) }, priya);
  assert.equal(c.verdict, 'BLOCK');
  assert.equal(await t.svc.guardStart(key), false); // Jira is not bounced back to To Do
  const ok = await t.svc.approve(key, priya);
  assert.equal(ok.activity.status, 'active');
  assert.equal(ok.activity.end, t.at(7));
});

test('LOCKS: a lock inside its window does not reach days ahead; past its window it does', async () => {
  const t = setup();
  const key = await t.jira.createIssue({ summary: 'isolate PDU-A3' });
  await t.svc.register(key, { kind: 'permit', hazard: 'ELECTRICAL_LOTO', zoneId: 'DH1', equipmentId: 'PDU-A3', start: t.at(-0.5), end: t.at(4) }, ravi);
  await t.svc.approve(key, priya);
  await t.svc.signOn(key, ravi);
  await t.svc.applyLocks(key, ravi, [{ label: 'PDU-A3 incomer', lockNo: 'L-1' }]);
  // A generator test two days out does not touch a 4-hour isolation.
  const g = await t.svc.checkZone({ zoneId: 'GEN', hazard: 'GENERATOR_TEST', start: t.at(48), end: t.at(50) }, priya);
  assert.equal(g.conflicts.filter((c) => c.otherKey === key).length, 0);
  // Overrun with locks still on: the room is not shown as idle, and the hazard reaches ahead.
  t.advance(6);
  await t.svc.monitor();
  const b = await t.svc.board(undefined, priya);
  const dh1 = b.zones.find((z) => z.id === 'DH1');
  assert.notEqual(dh1.state, 'idle');
  assert.equal(dh1.locked, true);
  const e = await t.svc.checkZone({ zoneId: 'DH1', hazard: 'ENERGISATION', start: t.at(30), end: t.at(31) }, priya);
  assert.equal(e.verdict, 'BLOCK');
});

test('CONFLICTS: one entry per pair, worst rule first, others listed under it', async () => {
  const t = setup();
  const key = await t.jira.createIssue({ summary: 'isolate' });
  await t.svc.register(key, { kind: 'permit', hazard: 'ELECTRICAL_LOTO', zoneId: 'DH1', equipmentId: 'PDU-A3', start: t.at(1), end: t.at(4) }, ravi);
  const gen = await t.jira.createIssue({ summary: 'generator test' });
  await t.svc.register(gen, { kind: 'workorder', hazard: 'GENERATOR_TEST', zoneId: 'GEN', equipmentId: 'GEN-1', start: t.at(2), end: t.at(3) }, fire);
  const p = (await t.svc.getIssue(key, priya)).activity;
  const c = p.conflicts.find((x) => x.otherKey === gen);
  assert.equal(c.severity, 'BLOCK');
  assert.ok(c.also.some((x) => x.ruleId === 'R10'));
  const b = await t.svc.board(undefined, priya);
  for (const a of b.items) assert.equal(new Set(a.conflicts.map((c) => c.otherKey)).size, a.conflicts.length);
});

test('SIGNAL and windows: bad dates and over-long windows are refused', async () => {
  const t = setup();
  await assert.rejects(t.svc.signal({ source: 'Fire panel', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', target: 'DH1', start: 'soon' }), /ISO 8601/);
  const r = await t.svc.signal({ source: 'Fire panel', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', target: 'DH1', start: t.at(40) });
  const rec = await t.svc.read(r.key);
  assert.ok(Date.parse(rec.end) > Date.parse(rec.start));
  const key = await t.jira.createIssue({ summary: 'long' });
  await assert.rejects(t.svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: t.at(1), end: t.at(400 * 24) }, ravi), /14 days/);
});

test('monitor result does not depend on record order', () => {
  const T = (h) => new Date(Date.UTC(2026, 11, 17) + h * H).toISOString();
  const acts = [
    { key: 'P1', kind: 'permit', status: 'active', hazard: 'HOT_WORK', zoneId: 'DH1', start: T(0), end: T(6), approvedAt: T(0), audit: [] },
    { key: 'W1', kind: 'workorder', status: 'scheduled', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', zoneId: 'DH1', start: T(2), end: T(3), audit: [] },
    { key: 'P2', kind: 'permit', status: 'active', hazard: 'ELECTRICAL_LOTO', zoneId: 'ERA', start: T(0), end: T(6), approvedAt: T(0), audit: [] },
  ];
  const a = runMonitor(acts, DEFAULT_SITE, T(1)).changed.map((r) => `${r.key}:${r.status}`).sort();
  const b = runMonitor([...acts].reverse(), DEFAULT_SITE, T(1)).changed.map((r) => `${r.key}:${r.status}`).sort();
  assert.deepEqual(a, b);
  assert.deepEqual(a, ['P1:suspended']);
});

test('checkZone answers hypothetical questions with reasons', async () => {
  const t = setup();
  await activeHotWork(t);
  const r = await t.svc.checkZone({ zoneId: 'DH1', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', start: t.at(1), end: t.at(2) });
  assert.equal(r.verdict, 'BLOCK');
  assert.equal(r.otherWorkInZone.length, 1);
  await assert.rejects(t.svc.checkZone({ zoneId: 'NOPE', hazard: 'HOT_WORK' }), { code: 'INVALID' });
});

test('demo seed + scripted events pull the right permits', async () => {
  const t = setup();
  const b0 = await t.svc.seedDemo({ withSop: true });
  assert.equal(b0.items.length, 11); // ten jobs and one fire-panel signal
  assert.ok(b0.items.every((i) => i.status !== 'suspended'), 'baseline starts clean');
  const find = (b, text) => b.items.find((i) => i.summary.includes(text));
  assert.equal(find(b0, 'cable-tray').handoverToName, 'Richard Hendricks (Night shift electrician)');
  assert.equal(find(b0, 'CRAH-2').status, 'closed');
  assert.ok(t.jira.issues.get(find(b0, 'CRAH-2').key).comments.some((c) => c.startsWith('🗂')), 'sign-off record posted');
  assert.equal(find(b0, 'bund access').verdict, 'BLOCK', 'the bund entry waits on the diesel delivery');
  assert.ok(b0.items.some((i) => i.signal && i.zoneId === 'LOAD'));

  let b = await t.svc.simulate('fire');
  assert.equal(find(b, 'cable-tray').status, 'suspended');
  b = await t.svc.simulate('generator');
  assert.equal(find(b, 'Chiller').status, 'suspended');
  b = await t.svc.simulate('energise');
  assert.equal(find(b, 'PDU-A3').status, 'suspended');
  assert.equal(b.zones.find((z) => z.id === 'DH1').state, 'block');
  assert.ok(b.upcoming.length >= 3);
});

test('demo reset resolves the previous demo tickets in Jira', async () => {
  const t = setup();
  const first = await t.svc.seedDemo();
  const oldKey = first.items.find((i) => !i.signal).key;
  await t.svc.seedDemo();
  assert.equal(t.jira.issues.get(oldKey).status, 'Done');
});

test('demo reset refuses to wipe real work, but reloads over demo data', async () => {
  const t = setup();
  await t.svc.seedDemo();
  await t.svc.simulate('fire');
  await t.svc.seedDemo(); // demo over demo is fine
  const real = await t.jira.createIssue({ summary: 'Real job' });
  await t.svc.register(real, { kind: 'workorder', hazard: 'INSPECTION', zoneId: 'DH2', start: t.at(1), end: t.at(2) }, ravi);
  await assert.rejects(t.svc.seedDemo(), { code: 'NOT_DEMO' });
  assert.ok((await t.svc.getIssue(real)).registered, 'real record survives');
});

test('only project admins approve; hidden issues cannot be read or changed', async () => {
  const jira = fakeJira({ approvers: ['u:priya'], hidden: ['OPS-999'] });
  const svc = createService({ store: memoryStore(), jira, clock: () => '2026-12-15T09:00:00.000Z' });
  const key = await jira.createIssue({ summary: 'hot' });
  await svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: '2026-12-15T10:00:00Z', end: '2026-12-15T12:00:00Z' }, ravi);
  await assert.rejects(svc.approve(key, fire), { code: 'FORBIDDEN' });
  assert.equal((await svc.approve(key, priya)).activity.status, 'approved');
  await assert.rejects(svc.getIssue('OPS-999', ravi), { code: 'FORBIDDEN' });
  await assert.rejects(svc.register('OPS-999', { kind: 'workorder', hazard: 'INSPECTION', zoneId: 'DH1', start: '2026-12-15T10:00:00Z', end: '2026-12-15T11:00:00Z' }, ravi), { code: 'FORBIDDEN' });
});

test('approval is refused when the SOP version cannot be read', async () => {
  const t = setup();
  t.jira.getPageVersion = async () => ({ error: true });
  const key = await t.jira.createIssue({ summary: 'hot' });
  await t.svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: t.at(1), end: t.at(2), sopPageId: 'hot-work' }, ravi);
  await assert.rejects(t.svc.approve(key, priya), { code: 'SOP_UNREADABLE' });
});

test('screens trigger at most one monitor pass a minute', async () => {
  const t = setup();
  let passes = 0;
  const list = t.store.list;
  t.store.list = (p) => (p === 'act:' && passes++, list(p));
  await t.svc.board();
  const after = passes;
  await t.svc.board();
  await t.svc.board();
  assert.equal(passes - after, 2, 'later boards only read, no monitor pass'); // one act: read per board
  t.advance(0.02); // 72 s
  await t.svc.board();
  assert.equal(passes - after, 4, 'stale after a minute: monitor runs again');
});

test('finished records move out of the live set but stay readable', async () => {
  const t = setup();
  const key = await t.jira.createIssue({ summary: 'loto' });
  await t.svc.register(key, { kind: 'permit', hazard: 'ELECTRICAL_LOTO', zoneId: 'ERA', start: t.at(0), end: t.at(1) }, ravi);
  await t.svc.approve(key, priya);
  await t.svc.close(key, ravi);
  assert.equal((await t.svc.activities()).length, 0);
  assert.equal((await t.store.get(`arch:${key}`)).status, 'closed');
  assert.equal((await t.svc.getIssue(key)).activity.status, 'closed');
  await assert.rejects(t.svc.register(key, { kind: 'permit', hazard: 'ELECTRICAL_LOTO', zoneId: 'ERA', start: t.at(2), end: t.at(3) }, ravi), { code: 'BAD_STATE' });
});

test('a suspended LOTO that was in place still blocks energising the room', async () => {
  const t = setup();
  const loto = await t.jira.createIssue({ summary: 'Isolate PDU' });
  await t.svc.register(loto, { kind: 'permit', hazard: 'ELECTRICAL_LOTO', zoneId: 'ERA', start: t.at(-1), end: t.at(2) }, ravi);
  await t.svc.approve(loto, priya);
  await t.svc.signOn(loto, ravi);
  await t.svc.applyLocks(loto, ravi, [{ label: 'CB-7', lockNo: 'L-2' }]);
  // Something else suspends the isolation permit while the locks are on.
  const cause = await t.jira.createIssue({ summary: 'Generator run' });
  await t.svc.register(cause, { kind: 'workorder', hazard: 'ENERGISATION', zoneId: 'ERA', start: t.at(0), end: t.at(1) }, fire);
  assert.equal((await t.svc.getIssue(loto)).activity.status, 'suspended');
  await t.svc.confirmStop(loto, ravi);
  await assert.rejects(t.svc.close(loto, ravi), { code: 'LOCKS_APPLIED' });
  // Long after the booked window, the locks are still physically on.
  t.advance(10);
  await t.svc.monitor();
  const r = await t.svc.checkZone({ zoneId: 'ERA', hazard: 'ENERGISATION', start: t.at(11), end: t.at(12) });
  assert.equal(r.verdict, 'BLOCK', 'locks are still on, so energising must stay blocked');
  await t.svc.removeLocks(loto, ravi);
  assert.equal((await t.svc.checkZone({ zoneId: 'ERA', hazard: 'ENERGISATION', start: t.at(11), end: t.at(12) })).verdict, 'CLEAR');
  await t.svc.close(loto, ravi);
});

test('site views keep hidden conflicts but blank their text; demo is admin-only', async () => {
  const jira = fakeJira({ approvers: ['u:priya'], hidden: ['OPS-102'] });
  const svc = createService({ store: memoryStore(), jira, clock: () => '2026-12-15T09:00:00.000Z' });
  const a = await jira.createIssue({ summary: 'Weld brackets' });
  const b = await jira.createIssue({ summary: 'Secret sprinkler isolation' });
  await svc.register(a, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: '2026-12-15T10:00:00Z', end: '2026-12-15T12:00:00Z' }, ravi);
  await svc.register(b, { kind: 'workorder', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', zoneId: 'DH1', start: '2026-12-15T10:00:00Z', end: '2026-12-15T12:00:00Z' }, { id: 'system', system: true });
  const view = await svc.board('2026-12-15T10:30:00.000Z', ravi);
  assert.ok(!JSON.stringify(view).includes('Secret'), 'hidden summary never leaves the service');
  assert.equal(view.zones.find((z) => z.id === 'DH1').state, 'block', 'the hazard itself is still shown');
  assert.equal((await svc.checkZone({ zoneId: 'DH1', hazard: 'HOT_WORK' }, { id: null })).verdict, 'BLOCK');
  await assert.rejects(svc.seedDemo({}, ravi), { code: 'FORBIDDEN' });
  await assert.rejects(svc.simulate('fire', ravi), { code: 'FORBIDDEN' });
});

test('INGEST: a plain labelled Jira ticket from another team pulls an active permit', async () => {
  const t = setup();
  const hot = await activeHotWork(t);
  const ticket = await t.jira.createIssue({ summary: 'Sprinkler valve swap' });
  assert.equal(await t.svc.ingest(ticket, { labels: ['facilities', 'note'], summary: 'x' }), null, 'unlabelled tickets are ignored');
  await t.svc.ingest(ticket, { labels: ['Zone-DH1', 'hazard-fire-suppression-impairment'], duedate: '2026-12-15', summary: 'Sprinkler valve swap' });
  const rec = await t.store.get(`act:${ticket}`);
  assert.equal(rec.kind, 'workorder');
  assert.equal((await t.svc.getIssue(hot)).activity.status, 'suspended');
  assert.ok(t.jira.issues.get(hot).labels.includes('permit-suspended'));
  // The permit's own PermitLock fields win over stray labels.
  assert.equal(await t.svc.ingest(hot, { ...(await t.jira.readWork(hot)), labels: ['zone-era', 'hazard-inspection'] }), null);
  // The ticket now carries the fields, and Jira shows the state.
  assert.equal(t.jira.issues.get(hot).state, 'SUSPENDED');
  assert.equal(t.jira.issues.get(hot).flagged, true);
  assert.equal(t.jira.issues.get(hot).status, 'On hold');
});

test('DEPENDENCY: energising a busway two rooms away conflicts with the PDU it feeds', async () => {
  const t = setup();
  const loto = await t.jira.createIssue({ summary: 'Isolate PDU-A3' });
  await t.svc.register(loto, { kind: 'permit', hazard: 'ELECTRICAL_LOTO', zoneId: 'DH1', equipmentId: 'PDU-A3', start: t.at(0), end: t.at(4) }, ravi);
  await t.svc.approve(loto, priya);
  // UPS-1 -> BW-4 -> PDU-A3: upstream by two hops, different rooms, no zone rule applies.
  const r = await t.svc.checkZone({ zoneId: 'UPS', hazard: 'ENERGISATION', start: t.at(1), end: t.at(2) });
  assert.equal(r.verdict, 'CLEAR', 'zone-level check alone cannot see it');
  const plan = await t.svc.nextSafeWindow({ hazard: 'ENERGISATION', zoneId: 'UPS', equipmentId: 'UPS-1', start: t.at(1), end: t.at(2) });
  assert.equal(plan.start, t.at(4), 'earliest safe start is when the isolation window ends');
  const wo = await t.jira.createIssue({ summary: 'Switch UPS-1' });
  const v = await t.svc.register(wo, { kind: 'workorder', hazard: 'ENERGISATION', zoneId: 'UPS', equipmentId: 'UPS-1', start: t.at(1), end: t.at(2) }, fire);
  assert.deepEqual(v.activity.causedSuspensionOf.map((x) => x.key), [loto]);
  const c = (await t.svc.getIssue(loto)).activity.suspension.conflicts[0];
  assert.equal(c.ruleId, 'R16');
  assert.equal(c.relation, 'dependent');
  // Downstream does not feed upstream: energising PDU-B1 does not touch PDU-A3.
  await t.svc.confirmStop?.(loto, ravi).catch(() => {});
  const side = await t.jira.createIssue({ summary: 'Switch PDU-B1' });
  const v2 = await t.svc.register(side, { kind: 'workorder', hazard: 'ENERGISATION', zoneId: 'DH2', equipmentId: 'PDU-B1', start: t.at(1), end: t.at(2) }, fire);
  assert.equal(v2.activity.verdict, 'CLEAR');
});

test('equipment must sit in the zone it is booked against', async () => {
  const t = setup();
  const k = await t.jira.createIssue({ summary: 'x' });
  await assert.rejects(t.svc.register(k, { kind: 'workorder', hazard: 'INSPECTION', zoneId: 'ERA', equipmentId: 'PDU-A3', start: t.at(1), end: t.at(2) }, ravi), { code: 'INVALID' });
});

test('STOP WORK escalates every interval until someone confirms', async () => {
  const t = setup();
  const key = await activeHotWork(t);
  const wo = await t.jira.createIssue({ summary: 'Valve isolation' });
  await t.svc.register(wo, { kind: 'workorder', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', zoneId: 'MER', equipmentId: 'PA-DH1', start: t.at(0), end: t.at(3) }, fire);
  assert.equal((await t.svc.getIssue(key)).activity.status, 'suspended', 'valve in MER protects DH1');
  t.advance(0.26);
  await t.svc.monitor();
  t.advance(0.26);
  await t.svc.monitor();
  await t.svc.monitor();
  const esc = (await t.svc.alerts()).filter((a) => a.type === 'ESCALATED');
  assert.equal(esc.length, 2, 'one per interval, not per pass');
  await t.svc.confirmStop(key, ravi);
  t.advance(1);
  await t.svc.monitor();
  assert.equal((await t.svc.alerts()).filter((a) => a.type === 'ESCALATED').length, 2, 'stops once confirmed');
});

test('a failed delivery is retried without repeating the parts that worked', async () => {
  const t = setup();
  const key = await activeHotWork(t);
  const notify = t.jira.notify;
  let fails = 1;
  t.jira.notify = async (...a) => {
    if (fails-- > 0) throw new Error('Jira 503');
    return notify(...a);
  };
  const wo = await t.jira.createIssue({ summary: 'Isolate sprinklers' });
  await t.svc.register(wo, { kind: 'workorder', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', zoneId: 'DH1', start: t.at(1), end: t.at(2) }, fire);
  assert.equal(t.jira.issues.get(key).notifications.length, 0);
  t.advance(0.05);
  await t.svc.monitor();
  assert.equal(t.jira.issues.get(key).notifications.length, 1, 'retried after backoff');
  assert.equal(t.jira.issues.get(key).comments.filter((c) => /STOP WORK/.test(c)).length, 1, 'comment not posted twice');
});

test('sign-on is refused if the site changed since approval', async () => {
  const t = setup();
  const key = await t.jira.createIssue({ summary: 'hot' });
  await t.svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: t.at(0), end: t.at(4) }, ravi);
  await t.svc.approve(key, priya);
  const wo = await t.jira.createIssue({ summary: 'imp' });
  await t.svc.register(wo, { kind: 'workorder', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', zoneId: 'DH1', start: t.at(0), end: t.at(1) }, fire);
  // The monitor already pulled it, so signing on is impossible either way.
  await assert.rejects(t.svc.signOn(key, ravi), { code: 'BAD_STATE' });
});

test('FIELDS: editing Work start/end in Jira moves the job; panel edits write the fields', async () => {
  const t = setup();
  const k = await t.jira.createIssue({ summary: 'Thermal scan' });
  // Someone fills in the fields on the issue in Jira.
  t.jira.issues.get(k).work = { zoneId: 'dh2', hazard: 'inspection', start: t.at(1), end: t.at(2) };
  await t.svc.ingest(k, await t.jira.readWork(k));
  assert.equal((await t.svc.read(k)).zoneId, 'DH2');
  Object.assign(t.jira.issues.get(k).work, { start: t.at(3), end: t.at(4) });
  await t.svc.ingest(k, await t.jira.readWork(k));
  assert.equal((await t.svc.read(k)).start, t.at(3));
  const p = await t.jira.createIssue({ summary: 'hot' });
  await t.svc.register(p, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: t.at(1), end: t.at(2) }, ravi);
  assert.equal((await t.jira.readWork(p)).zoneId, 'DH1');
  assert.equal(t.jira.issues.get(p).state, 'REQUESTED');
  await t.svc.approve(p, priya);
  assert.equal(t.jira.issues.get(p).state, 'READY');
});

test('moving a permit to In Progress without sign-on is undone; a signed-on one stays', async () => {
  const t = setup();
  const key = await t.jira.createIssue({ summary: 'hot' });
  await t.svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH2', start: t.at(0), end: t.at(4) }, ravi);
  await t.svc.approve(key, priya);
  assert.equal(await t.svc.guardStart(key), true);
  assert.equal(t.jira.issues.get(key).status, 'To Do');
  await t.svc.signOn(key, ravi);
  assert.equal(await t.svc.guardStart(key), false);
});

test('ADMIN: a stricter rule is versioned and pulls live work at once; settings are validated', async () => {
  const t = setup();
  const hot = await t.jira.createIssue({ summary: 'hot' });
  await t.svc.register(hot, { kind: 'permit', hazard: 'WORK_AT_HEIGHT', zoneId: 'DH2', start: t.at(0), end: t.at(4) }, ravi);
  await t.svc.approve(hot, priya);
  await t.svc.signOn(hot, ravi);
  const floor = await t.jira.createIssue({ summary: 'floor' });
  await t.svc.register(floor, { kind: 'workorder', hazard: 'RAISED_FLOOR_WORK', zoneId: 'DH2', start: t.at(0), end: t.at(2) }, fire);
  const before = (await t.svc.read(hot)).status;
  const rs = (await t.svc.adminView(priya)).rules;
  const rule = rs.rules.find((r) => r.id === 'R13');
  await assert.rejects(t.svc.saveRules({ changes: { [rule.id]: 'BLOCK' } }, priya), { code: 'INVALID' });
  const out = await t.svc.saveRules({ changes: { [rule.id]: 'BLOCK' }, note: 'Sparks from height' }, priya);
  assert.equal(out.rules.version, 2);
  assert.deepEqual(out.rules.history[0].diff, [{ id: rule.id, from: rule.severity, to: 'BLOCK' }]);
  assert.notEqual(before, 'suspended');
  assert.equal((await t.svc.read(hot)).status, 'suspended');
  await assert.rejects(t.svc.saveSettings({ timezone: 'Mars/Base' }, priya), { code: 'INVALID' });
  await assert.rejects(t.svc.saveSettings({ escalationMinutes: 1 }, priya), { code: 'INVALID' });
  assert.equal((await t.svc.saveSettings({ escalationMinutes: 30, shiftLead: 'u:priya' }, priya)).settings.escalationMinutes, 30);
});

test('SIGNAL: a fire-panel impairment pulls hot work, repeats upsert, and cleared ends it', async () => {
  const t = setup();
  const hot = await t.jira.createIssue({ summary: 'hot' });
  await t.svc.register(hot, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: t.at(0), end: t.at(4) }, ravi);
  await t.svc.approve(hot, priya);
  await t.svc.signOn(hot, ravi);
  await assert.rejects(t.svc.signal({ source: 'Fire panel', target: 'NOWHERE', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT' }), { code: 'INVALID' });
  const first = await t.svc.signal({ source: 'Fire panel', target: 'PA-DH1', hazard: 'fire-suppression-impairment' });
  assert.equal(first.status, 'active');
  assert.equal((await t.svc.read(hot)).status, 'suspended');
  const again = await t.svc.signal({ source: 'Fire panel', target: 'PA-DH1', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT' });
  assert.deepEqual(again, { key: first.key, status: 'updated' });
  assert.equal((await t.svc.activities()).filter((a) => a.signal).length, 1);
  // No Jira writes for the signal itself, and no comment aimed at it.
  assert.ok(!t.jira.log.some((l) => l.key === first.key));
  assert.deepEqual(await t.svc.signal({ source: 'Fire panel', target: 'PA-DH1', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', cleared: true }), { key: first.key, status: 'cleared' });
  assert.equal((await t.svc.activities()).filter((a) => a.signal).length, 0);
});

test('PACK: signing off a permit files its full record on the issue, once', async () => {
  const t = setup();
  const key = await t.jira.createIssue({ summary: 'hot' });
  await t.svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH2', start: t.at(0), end: t.at(4) }, ravi);
  await t.svc.approve(key, priya);
  await t.svc.signOn(key, ravi);
  await t.svc.close(key, ravi, 'Area checked, fire watch done');
  const packs = t.jira.issues.get(key).comments.filter((c) => c.startsWith('🗂'));
  assert.equal(packs.length, 1);
  for (const want of ['Approved by: Priya', 'SIGNED_ON', 'SIGNED_OFF', 'fire watch done']) assert.ok(packs[0].includes(want), want);
  await t.svc.monitor();
  assert.equal(t.jira.issues.get(key).comments.filter((c) => c.startsWith('🗂')).length, 1);
});

test('HANDOVER: the outgoing holder offers, only the named person can accept, the approver cannot hold', async () => {
  const t = setup();
  const sam = { id: 'u:sam', name: 'Sam' };
  const key = await activeHotWork(t); // ravi holds, priya approved
  await assert.rejects(t.svc.handover(key, ravi, { to: priya.id, toName: 'Priya', note: 'x' }), /approved this permit/);
  await assert.rejects(t.svc.handover(key, ravi, { to: sam.id, toName: 'Sam', note: '' }), /note/);
  const v = await t.svc.handover(key, ravi, { to: sam.id, toName: 'Sam', note: 'Fire watch posted, cutting 60% done' });
  assert.equal(v.activity.handoverTo, sam.id);
  assert.equal(v.activity.status, 'active');
  await assert.rejects(t.svc.acceptHandover(key, priya), /Sam/);
  const done = await t.svc.acceptHandover(key, sam);
  assert.equal(done.activity.signedOnBy, sam.id);
  assert.equal(done.activity.handoverTo, null);
  assert.deepEqual(done.activity.audit.slice(-2).map((x) => x.action), ['HANDOVER_OFFERED', 'HANDED_OVER']);
});

test('PACK: the permit record shows site time, not raw UTC', async () => {
  const t = setup();
  const key = await t.jira.createIssue({ summary: 'hot' });
  await t.svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH2', start: t.at(0), end: t.at(4) }, ravi);
  await t.svc.approve(key, priya);
  await t.svc.signOn(key, ravi);
  await t.svc.close(key, ravi, 'done');
  const pack = t.jira.issues.get(key).comments.find((c) => c.startsWith('🗂'));
  assert.ok(!/\d{4}-\d\d-\d\dT/.test(pack), pack);
  assert.ok(pack.includes('Europe/London'));
});

test('SYNC: a later success clears the board warning for the same thing', async () => {
  const t = setup();
  await t.svc.syncFailed('building signal', new Error('rejected: missing or wrong x-permitlock-secret header'));
  assert.ok((await t.svc.board(undefined, priya)).syncError);
  await t.svc.signal({ source: 'Fire panel', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', target: 'DH1' });
  assert.equal((await t.svc.board(undefined, priya)).syncError, undefined);
});

test('SAFE WINDOW: a suggestion after a locked isolation says it assumes the locks come off', async () => {
  const t = setup();
  const lo = await t.jira.createIssue({ summary: 'isolate' });
  await t.svc.register(lo, { kind: 'permit', hazard: 'ELECTRICAL_LOTO', zoneId: 'ERA', start: t.at(-0.5), end: t.at(2) }, ravi);
  await t.svc.approve(lo, priya);
  await t.svc.signOn(lo, ravi);
  await t.svc.applyLocks(lo, ravi, [{ label: 'CB-7', lockNo: 'L-3' }]);
  const r = await t.svc.nextSafeWindow({ hazard: 'ENERGISATION', zoneId: 'ERA', start: t.at(0), end: t.at(1) }, priya);
  assert.equal(r.start, t.at(2));
  assert.deepEqual(r.assumes, [lo]);
});

test('EXPIRY: a request nobody approved drops out once its window has passed', async () => {
  const t = setup();
  const key = await t.jira.createIssue({ summary: 'late' });
  await t.svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH2', start: t.at(1), end: t.at(3) }, ravi);
  t.advance(4);
  await t.svc.monitor();
  const a = (await t.svc.getIssue(key, priya)).activity;
  assert.equal(a.status, 'expired');
  assert.equal(a.audit.at(-1).note, 'Window ended before approval');
});

async function activeLoto(t, equipmentId = 'PDU-A3', zoneId = 'DH1') {
  const key = await t.jira.createIssue({ summary: `isolate ${equipmentId}` });
  await t.svc.register(key, { kind: 'permit', hazard: 'ELECTRICAL_LOTO', zoneId, equipmentId, start: t.at(-0.5), end: t.at(4) }, ravi);
  await t.svc.approve(key, priya);
  await t.svc.signOn(key, ravi);
  return key;
}

test('ISOLATION: every point needs a lock, no lock twice, and not someone else\'s lock', async () => {
  const t = setup();
  const key = await activeLoto(t);
  await assert.rejects(t.svc.applyLocks(key, ravi, []), { code: 'INVALID' });
  await assert.rejects(t.svc.applyLocks(key, ravi, [{ label: 'CB-7', lockNo: '' }]), { code: 'INVALID' });
  await assert.rejects(t.svc.applyLocks(key, ravi, [{ label: 'a', lockNo: 'L-1' }, { label: 'b', lockNo: 'l-1' }]), { code: 'INVALID' });
  await assert.rejects(t.svc.applyLocks(key, priya, [{ label: 'a', lockNo: 'L-1' }]), { code: 'NOT_HOLDER' });
  await t.svc.applyLocks(key, ravi, [{ label: 'a', lockNo: 'L-1' }]);
  assert.match(t.jira.issues.get(key).comments.at(-1), /Not yet verified/);
  const other = await activeLoto(t, 'PDU-B1', 'DH2');
  await assert.rejects(t.svc.applyLocks(other, ravi, [{ label: 'x', lockNo: 'L-1' }]), /already fitted on/);
});

test('ISOLATION: a second person verifies; no handover and no lock removal by others', async () => {
  const t = setup();
  const key = await activeLoto(t);
  await t.svc.applyLocks(key, ravi, [{ label: 'a', lockNo: 'L-1' }]);
  await assert.rejects(t.svc.handover(key, ravi, { to: fire.id, toName: fire.name, note: 'n' }), { code: 'UNVERIFIED' });
  await assert.rejects(t.svc.verifyIsolation(key, ravi), { code: 'SELF_VERIFY' });
  assert.equal((await t.svc.verifyIsolation(key, priya)).activity.isolation.verifiedByName, 'Priya');
  await t.svc.handover(key, ravi, { to: fire.id, toName: fire.name, note: 'n' });
  await assert.rejects(t.svc.removeLocks(key, priya), { code: 'NOT_HOLDER' });
  const off = await t.svc.removeLocks(key, ravi);
  assert.match(off.activity.audit.at(-1).note, /L-1 removed/);
});

test('ISOLATION: a point on other equipment blocks switching that equipment', async () => {
  const t = setup();
  // LOTO on PDU-B1 (fed from UPS-1), with an extra lock on busway BW-4 in another room.
  const key = await activeLoto(t, 'PDU-B1', 'DH2');
  const bw = { zoneId: 'ERA', equipmentId: 'BW-4', hazard: 'ENERGISATION', start: t.at(1), end: t.at(2) };
  assert.equal((await t.svc.checkZone(bw, priya)).conflicts.filter((c) => c.otherKey === key).length, 0);
  await t.svc.applyLocks(key, ravi, [{ label: 'PDU-B1 incomer', equipmentId: 'PDU-B1', lockNo: 'L-1' }, { label: 'BW-4 tap-off', equipmentId: 'BW-4', lockNo: 'L-2' }]);
  assert.equal((await t.svc.checkZone(bw, priya)).verdict, 'BLOCK');
});

test('ISOLATION: suggestions follow the supply back and warn what else goes dead', async () => {
  const t = setup();
  const key = await activeLoto(t, 'PDU-B1', 'DH2');
  const s = await t.svc.suggestIsolation(key, priya);
  assert.deepEqual(s.points.map((p) => p.equipmentId), ['PDU-B1', 'UPS-1']);
  assert.match(s.note, /Standby generator 1 → Main switchboard → UPS module 1 → PDU B1/);
  assert.match(s.note, /would also cut .*Busway BW-4/);
});
