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
  const view = await t.svc.approve(key, priya);
  assert.equal(view.activity.status, 'active');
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
  await assert.rejects(t.svc.approve(key, priya), { code: 'BLOCKED' });
  t.advance(1.5); // impairment window over
  const v = await t.svc.approve(key, priya);
  assert.equal(v.activity.status, 'active');
  assert.deepEqual(v.activity.audit.map((a) => a.action), ['REQUESTED', 'APPROVED', 'ACTIVATED', 'SUSPENDED', 'APPROVED', 'ACTIVATED']);
});

test('permits activate when their window opens and expire when it closes', async () => {
  const t = setup();
  const key = await t.jira.createIssue({ summary: 'loto' });
  await t.svc.register(key, { kind: 'permit', hazard: 'ELECTRICAL_LOTO', zoneId: 'ERA', start: t.at(1), end: t.at(3) }, ravi);
  assert.equal((await t.svc.approve(key, priya)).activity.status, 'approved');
  t.advance(1.1);
  await t.svc.monitor();
  assert.equal((await t.svc.getIssue(key)).activity.status, 'active');
  t.advance(2);
  await t.svc.monitor();
  assert.equal((await t.svc.getIssue(key)).activity.status, 'expired');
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

test('editing an approved permit sends it back for approval', async () => {
  const t = setup();
  const key = await activeHotWork(t);
  const v = await t.svc.register(key, { kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH2', start: t.at(0), end: t.at(5) }, ravi);
  assert.equal(v.activity.status, 'requested');
  assert.equal(v.activity.audit.at(-1).action, 'RESCHEDULED');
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
  assert.equal(b0.items.length, 6);
  assert.ok(b0.items.every((i) => i.status !== 'suspended'), 'baseline starts clean');
  const find = (b, text) => b.items.find((i) => i.summary.includes(text));

  let b = await t.svc.simulate('fire');
  assert.equal(find(b, 'cable-tray').status, 'suspended');
  b = await t.svc.simulate('generator');
  assert.equal(find(b, 'Chiller').status, 'suspended');
  b = await t.svc.simulate('energise');
  assert.equal(find(b, 'PDU-A3').status, 'suspended');
  assert.equal(b.zones.find((z) => z.id === 'DH1').state, 'block');
  assert.ok(b.upcoming.length >= 3);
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
  await t.svc.register(loto, { kind: 'permit', hazard: 'ELECTRICAL_LOTO', zoneId: 'ERA', start: t.at(-1), end: t.at(6) }, ravi);
  assert.equal((await t.svc.approve(loto, priya)).activity.status, 'active');
  // Something else suspends the isolation permit while the locks are on.
  const cause = await t.jira.createIssue({ summary: 'Generator run' });
  await t.svc.register(cause, { kind: 'workorder', hazard: 'ENERGISATION', zoneId: 'ERA', start: t.at(0), end: t.at(1) }, fire);
  assert.equal((await t.svc.getIssue(loto)).activity.status, 'suspended');
  const r = await t.svc.checkZone({ zoneId: 'ERA', hazard: 'ENERGISATION', start: t.at(2), end: t.at(3) });
  assert.equal(r.verdict, 'BLOCK', 'locks are still on, so energising must stay blocked');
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
  assert.equal(rec.auto, true);
  assert.equal(rec.kind, 'workorder');
  assert.equal((await t.svc.getIssue(hot)).activity.status, 'suspended');
  assert.ok(t.jira.issues.get(hot).labels.includes('permit-suspended'));
  // Panel-registered records are never overwritten by labels.
  assert.equal(await t.svc.ingest(hot, { labels: ['zone-era', 'hazard-inspection'] }), null);
});
