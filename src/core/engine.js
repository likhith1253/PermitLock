import { HAZARDS, RULES, rulesFor } from './catalog.js';

const SCOPE_RANK = { ZONE: 0, ADJACENT: 1, SITE: 2 };
const RELATION_RANK = { same: 0, adjacent: 1, site: 2 };
const SEVERITY_RANK = { CLEAR: 0, WARN: 1, BLOCK: 2 };

export const ms = (iso) => new Date(iso).getTime();

// Applied locks stay a hazard until someone removes them, whatever the booked window said.
export const endOf = (a) => (a.locks === 'applied' ? Infinity : ms(a.end));

export function overlaps(a, b) {
  return ms(a.start) < endOf(b) && ms(b.start) < endOf(a);
}

export function overlapWindow(a, b) {
  const end = Math.min(endOf(a), endOf(b));
  return {
    start: new Date(Math.max(ms(a.start), ms(b.start))).toISOString(),
    end: Number.isFinite(end) ? new Date(end).toISOString() : null,
  };
}

/** Everything reachable downstream of a node along one edge type (feeds, cools, protects). */
export function downstream(site, from, edge) {
  const seen = new Set();
  const queue = [from];
  while (queue.length) {
    const n = queue.shift();
    for (const e of site.edges || []) {
      if (e.type === edge && e.from === n && !seen.has(e.to)) {
        seen.add(e.to);
        queue.push(e.to);
      }
    }
  }
  return seen;
}

const nodeOf = (act) => act.equipmentId || act.zoneId;

export function zoneRelation(site, z1, z2) {
  if (z1 === z2) return 'same';
  const adj = site.adjacency.some(([a, b]) => (a === z1 && b === z2) || (a === z2 && b === z1));
  return adj ? 'adjacent' : 'site';
}

// Hazards whose physical state (locks, impairment, shutdown, open space) outlasts the work itself.
export const PERSISTS = ['ELECTRICAL_LOTO', 'FIRE_SUPPRESSION_IMPAIRMENT', 'COOLING_SHUTDOWN', 'CONFINED_SPACE'];

/** Is this record a live hazard other work must respect? Ready (approved) permits count. */
export function isLiveHazard(act) {
  if (act.locks === 'applied') return true;
  if (act.kind === 'workorder') return act.status === 'scheduled';
  return act.status === 'approved' || act.status === 'active';
}

// The id includes where and when the other job is, so an acknowledgement stops
// counting once that job moves.
export const conflictId = (other, ruleId) => `${other.key}:${ruleId}:${other.zoneId}:${ms(other.start)}-${ms(other.end)}`;

/**
 * Evaluate one activity (real or hypothetical) against everything else on site.
 * Pure and deterministic: same inputs, same verdict, on every surface.
 */
export function evaluate(target, others, site, now, { rules = RULES, soft = [] } = {}) {
  // Only the part of the window still ahead matters: a job that already finished
  // cannot endanger work that is still running.
  if (now) target = { ...target, start: new Date(Math.max(ms(target.start), ms(now))).toISOString() };
  const conflicts = [];
  if (ms(target.end) <= ms(target.start)) return { verdict: 'CLEAR', conflicts };
  // soft: records counted only for planning (e.g. requested permits when suggesting a window).
  for (const other of [...others, ...soft]) {
    if (other.key === target.key || !(isLiveHazard(other) || soft.includes(other)) || !overlaps(target, other)) continue;
    const zoneRel = zoneRelation(site, target.zoneId, other.zoneId);
    for (const rule of rulesFor(target.hazard, other.hazard, rules)) {
      let relation = zoneRel;
      if (rule.scope === 'DEPENDENT') {
        // Direction matters: the rule's "a" side must be upstream of the "b" side.
        const pairs = rule.a === rule.b ? [[target, other], [other, target]] : rule.a === target.hazard ? [[target, other]] : [[other, target]];
        const hit = pairs.some(([up, down]) => {
          const reach = downstream(site, nodeOf(up), rule.edge);
          return reach.has(down.equipmentId) || reach.has(down.zoneId);
        });
        if (!hit) continue;
        relation = 'dependent';
      } else if (RELATION_RANK[zoneRel] > SCOPE_RANK[rule.scope]) continue;
      conflicts.push({
        id: conflictId(other, rule.id),
        otherKey: other.key,
        otherSummary: other.summary,
        otherHazard: other.hazard,
        otherZoneId: other.zoneId,
        otherEquipmentId: other.equipmentId || null,
        relation,
        edge: rule.edge || null,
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
  if (input.equipmentId) {
    const eq = (site.equipment || []).find((e) => e.id === input.equipmentId);
    if (!eq) errors.push(`unknown equipment: ${input.equipmentId}`);
    else if (eq.zoneId !== input.zoneId) errors.push(`${eq.id} is in ${eq.zoneId}, not ${input.zoneId}`);
  }
  if (Number.isNaN(ms(input.start)) || Number.isNaN(ms(input.end))) errors.push('start and end must be valid dates');
  else if (ms(input.end) <= ms(input.start)) errors.push('end must be after start');
  return errors;
}
