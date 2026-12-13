import { HAZARDS, rulesFor } from './catalog.js';

const SCOPE_RANK = { ZONE: 0, ADJACENT: 1, SITE: 2 };
const RELATION_RANK = { same: 0, adjacent: 1, site: 2 };
const SEVERITY_RANK = { CLEAR: 0, WARN: 1, BLOCK: 2 };

export const ms = (iso) => new Date(iso).getTime();

export function overlaps(a, b) {
  return ms(a.start) < ms(b.end) && ms(b.start) < ms(a.end);
}

export function overlapWindow(a, b) {
  return {
    start: new Date(Math.max(ms(a.start), ms(b.start))).toISOString(),
    end: new Date(Math.min(ms(a.end), ms(b.end))).toISOString(),
  };
}

export function zoneRelation(site, z1, z2) {
  if (z1 === z2) return 'same';
  const adj = site.adjacency.some(([a, b]) => (a === z1 && b === z2) || (a === z2 && b === z1));
  return adj ? 'adjacent' : 'site';
}

/** Is this record a live hazard other work must respect? */
// Suspending these permits stops the work, not the hazard: locks, impairments and shutdowns
// stay in place until someone removes them, so they keep blocking other work.
const PERSISTS = ['ELECTRICAL_LOTO', 'FIRE_SUPPRESSION_IMPAIRMENT', 'COOLING_SHUTDOWN', 'CONFINED_SPACE'];

export function isLiveHazard(act) {
  if (act.kind === 'workorder') return act.status === 'scheduled';
  if (act.status === 'suspended') return !!act.suspension?.wasActive && PERSISTS.includes(act.hazard);
  return act.status === 'approved' || act.status === 'active';
}

// The id includes where and when the other job is, so an acknowledgement stops
// counting once that job moves.
export const conflictId = (other, ruleId) => `${other.key}:${ruleId}:${other.zoneId}:${ms(other.start)}-${ms(other.end)}`;

/**
 * Evaluate one activity (real or hypothetical) against everything else on site.
 * Pure and deterministic: same inputs, same verdict, on every surface.
 */
export function evaluate(target, others, site, now) {
  // Only the part of the window still ahead matters: a job that already finished
  // cannot endanger work that is still running.
  if (now) target = { ...target, start: new Date(Math.max(ms(target.start), ms(now))).toISOString() };
  const conflicts = [];
  if (ms(target.end) <= ms(target.start)) return { verdict: 'CLEAR', conflicts };
  for (const other of others) {
    if (other.key === target.key || !isLiveHazard(other) || !overlaps(target, other)) continue;
    const relation = zoneRelation(site, target.zoneId, other.zoneId);
    for (const rule of rulesFor(target.hazard, other.hazard)) {
      if (RELATION_RANK[relation] > SCOPE_RANK[rule.scope]) continue;
      conflicts.push({
        id: conflictId(other, rule.id),
        otherKey: other.key,
        otherSummary: other.summary,
        otherHazard: other.hazard,
        otherZoneId: other.zoneId,
        relation,
        ruleId: rule.id,
        severity: rule.severity,
        reason: rule.reason,
        ref: rule.ref,
        window: overlapWindow(target, other),
      });
    }
  }
  conflicts.sort((x, y) => SEVERITY_RANK[y.severity] - SEVERITY_RANK[x.severity] || ms(x.window.start) - ms(y.window.start));
  return { verdict: worst(conflicts.map((c) => c.severity)), conflicts };
}

export function worst(severities) {
  return severities.reduce((w, s) => (SEVERITY_RANK[s] > SEVERITY_RANK[w] ? s : w), 'CLEAR');
}

/** Validate user input for an activity; returns a list of problems (empty = ok). */
export function validateActivity(input, site) {
  const errors = [];
  if (!['permit', 'workorder'].includes(input.kind)) errors.push('kind must be permit or workorder');
  if (!HAZARDS[input.hazard]) errors.push(`unknown hazard type: ${input.hazard}`);
  if (!site.zones.some((z) => z.id === input.zoneId)) errors.push(`unknown zone: ${input.zoneId}`);
  if (Number.isNaN(ms(input.start)) || Number.isNaN(ms(input.end))) errors.push('start and end must be valid dates');
  else if (ms(input.end) <= ms(input.start)) errors.push('end must be after start');
  return errors;
}
