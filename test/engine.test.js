import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, overlaps, zoneRelation, validateActivity } from '../src/core/engine.js';
import { DEFAULT_SITE as site } from '../src/core/site.js';
import { RULES, HAZARDS } from '../src/core/catalog.js';

const T = (h) => new Date(Date.UTC(2026, 11, 17, 0) + h * 3600_000).toISOString();
const act = (key, hazard, zoneId, s, e, extra = {}) => ({ key, hazard, zoneId, start: T(s), end: T(e), kind: 'workorder', status: 'scheduled', summary: key, ...extra });

test('every rule references known hazards', () => {
  for (const r of RULES) {
    assert.ok(HAZARDS[r.a] && HAZARDS[r.b], r.id);
    assert.ok(['BLOCK', 'WARN'].includes(r.severity));
    assert.ok(['ZONE', 'ADJACENT', 'SITE', 'DEPENDENT'].includes(r.scope));
    if (r.scope === 'DEPENDENT') assert.ok(['feeds', 'cools', 'protects'].includes(r.edge), r.id);
  }
});

test('overlap is half-open: back-to-back windows do not collide', () => {
  assert.equal(overlaps({ start: T(0), end: T(2) }, { start: T(2), end: T(4) }), false);
  assert.equal(overlaps({ start: T(0), end: T(3) }, { start: T(2), end: T(4) }), true);
});

test('zone relation uses adjacency both ways', () => {
  assert.equal(zoneRelation(site, 'DH1', 'DH1'), 'same');
  assert.equal(zoneRelation(site, 'ERA', 'DH1'), 'adjacent');
  assert.equal(zoneRelation(site, 'DH1', 'FUEL'), 'site');
});

test('hot work vs sprinkler impairment in the same zone blocks', () => {
  const hot = act('P1', 'HOT_WORK', 'DH1', 10, 16, { kind: 'permit', status: 'requested' });
  const r = evaluate(hot, [act('W1', 'FIRE_SUPPRESSION_IMPAIRMENT', 'DH1', 12, 15)], site);
  assert.equal(r.verdict, 'BLOCK');
  assert.equal(r.conflicts[0].ruleId, 'R01');
  assert.deepEqual(r.conflicts[0].window, { start: T(12), end: T(15) });
});

test('same-zone rule does not fire across zones', () => {
  const hot = act('P1', 'HOT_WORK', 'DH1', 10, 16);
  assert.equal(evaluate(hot, [act('W1', 'FIRE_SUPPRESSION_IMPAIRMENT', 'DH2', 12, 15)], site).verdict, 'CLEAR');
});

test('time-aware: future overlap is caught, non-overlap is not', () => {
  const chiller = act('P3', 'COOLING_SHUTDOWN', 'CHL', 62, 66, { kind: 'permit', status: 'approved' });
  assert.equal(evaluate(act('W9', 'GENERATOR_TEST', 'GEN', 64, 65), [chiller], site).verdict, 'BLOCK');
  assert.equal(evaluate(act('W9', 'GENERATOR_TEST', 'GEN', 66, 67), [chiller], site).verdict, 'CLEAR');
});

test('requested, suspended and finished work is not a live hazard', () => {
  const hot = act('P1', 'HOT_WORK', 'DH1', 10, 16);
  for (const other of [
    act('P2', 'FIRE_SUPPRESSION_IMPAIRMENT', 'DH1', 11, 12, { kind: 'permit', status: 'requested' }),
    act('P2', 'FIRE_SUPPRESSION_IMPAIRMENT', 'DH1', 11, 12, { kind: 'permit', status: 'suspended' }),
    act('W2', 'FIRE_SUPPRESSION_IMPAIRMENT', 'DH1', 11, 12, { status: 'done' }),
  ]) assert.equal(evaluate(hot, [other], site).verdict, 'CLEAR');
});

test('the past part of a window is ignored once now is given', () => {
  const hot = act('P1', 'HOT_WORK', 'DH1', 10, 16);
  const past = act('W1', 'FIRE_SUPPRESSION_IMPAIRMENT', 'DH1', 11, 12);
  assert.equal(evaluate(hot, [past], site, T(9)).verdict, 'BLOCK');
  assert.equal(evaluate(hot, [past], site, T(13)).verdict, 'CLEAR');
});

test('conflict id changes when the other job moves', () => {
  const p = act('P1', 'WORK_AT_HEIGHT', 'DH1', 10, 16);
  const a = evaluate(p, [act('W1', 'RAISED_FLOOR_WORK', 'DH1', 11, 12)], site).conflicts[0].id;
  const b = evaluate(p, [act('W1', 'RAISED_FLOOR_WORK', 'DH1', 13, 14)], site).conflicts[0].id;
  assert.notEqual(a, b);
});

test('validation catches bad input', () => {
  assert.deepEqual(validateActivity({ kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: T(1), end: T(2) }, site), []);
  assert.equal(validateActivity({ kind: 'x', hazard: 'NOPE', zoneId: 'Z', start: T(2), end: T(1) }, site).length, 4);
});
