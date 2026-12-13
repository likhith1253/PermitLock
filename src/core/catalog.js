// Hazard types and SIMOPS conflict rules for data-centre and facilities work.
// Rules are a starting set grounded in public standards; each site tunes its own.

export const HAZARDS = {
  HOT_WORK: { label: 'Hot work', hint: 'Welding, cutting, grinding, brazing', permit: true },
  FIRE_SUPPRESSION_IMPAIRMENT: { label: 'Fire suppression impairment', hint: 'Sprinkler, pre-action, gas suppression or detection taken out of service', permit: true },
  ELECTRICAL_LOTO: { label: 'Electrical isolation (LOTO)', hint: 'Lockout/tagout on PDU, UPS, switchgear, busway', permit: true },
  ENERGISATION: { label: 'Energisation / switching', hint: 'Switching, re-energising or transferring circuits', permit: true },
  GENERATOR_TEST: { label: 'Generator run / load-bank test', hint: 'Engine run, load transfer, load-bank testing', permit: false },
  COOLING_SHUTDOWN: { label: 'Cooling plant shutdown', hint: 'Chiller, CRAH/CRAC, pump or cooling tower out of service', permit: true },
  BATTERY_WORK: { label: 'UPS battery work', hint: 'Battery replacement, string isolation, VRLA or Li-ion', permit: true },
  REFRIGERANT_WORK: { label: 'Refrigerant handling', hint: 'Recovery, charging, leak repair', permit: false },
  FUEL_TRANSFER: { label: 'Diesel fuel delivery / transfer', hint: 'Tanker delivery, polishing, day-tank transfer', permit: false },
  CONFINED_SPACE: { label: 'Confined space entry', hint: 'Tanks, pits, plenums, cable vaults', permit: true },
  WORK_AT_HEIGHT: { label: 'Work at height', hint: 'Ladders, MEWPs over racks, roof edges', permit: true },
  RAISED_FLOOR_WORK: { label: 'Raised floor / underfloor work', hint: 'Tiles lifted, underfloor cabling', permit: false },
  INSPECTION: { label: 'Inspection / walkdown', hint: 'Visual checks, low risk', permit: false },
};

// scope: ZONE = same zone, ADJACENT = same or neighbouring zone, SITE = anywhere on site,
// DEPENDENT = connected through the site's equipment graph
export const RULES = [
  { id: 'R01', a: 'HOT_WORK', b: 'FIRE_SUPPRESSION_IMPAIRMENT', scope: 'ZONE', severity: 'BLOCK',
    reason: 'Hot work needs working fire protection, and suppression in this zone is impaired.', ref: 'NFPA 51B' },
  { id: 'R02', a: 'HOT_WORK', b: 'FUEL_TRANSFER', scope: 'ADJACENT', severity: 'BLOCK',
    reason: 'Ignition source near diesel transfer and fuel vapour.', ref: 'OSHA 29 CFR 1910.252; NFPA 51B' },
  { id: 'R03', a: 'HOT_WORK', b: 'BATTERY_WORK', scope: 'ZONE', severity: 'BLOCK',
    reason: 'Battery work can release hydrogen or trigger thermal runaway; no ignition sources allowed.', ref: 'NFPA 51B' },
  { id: 'R04', a: 'HOT_WORK', b: 'REFRIGERANT_WORK', scope: 'ZONE', severity: 'BLOCK',
    reason: 'Heat decomposes refrigerant into toxic gases.', ref: 'OSHA 29 CFR 1910.252' },
  { id: 'R05', a: 'ELECTRICAL_LOTO', b: 'ENERGISATION', scope: 'ZONE', severity: 'BLOCK',
    reason: 'Switching is planned where circuits are locked out for people working on them.', ref: 'OSHA 29 CFR 1910.147; NFPA 70E' },
  { id: 'R06', a: 'GENERATOR_TEST', b: 'COOLING_SHUTDOWN', scope: 'SITE', severity: 'BLOCK',
    reason: 'Generator test while cooling capacity is reduced removes redundancy; a failed transfer becomes a thermal event.', ref: 'Concurrent maintainability (site MOP)' },
  { id: 'R07', a: 'COOLING_SHUTDOWN', b: 'COOLING_SHUTDOWN', scope: 'SITE', severity: 'BLOCK',
    reason: 'Two cooling shutdowns at once drops the site below N+1 cooling.', ref: 'Concurrent maintainability (site MOP)' },
  { id: 'R08', a: 'CONFINED_SPACE', b: 'HOT_WORK', scope: 'ADJACENT', severity: 'BLOCK',
    reason: 'Fumes and heat can enter the confined space.', ref: 'OSHA 29 CFR 1910.146' },
  { id: 'R09', a: 'CONFINED_SPACE', b: 'REFRIGERANT_WORK', scope: 'ADJACENT', severity: 'BLOCK',
    reason: 'Leaked refrigerant sinks into low spaces and displaces oxygen.', ref: 'OSHA 29 CFR 1910.146' },
  { id: 'R10', a: 'GENERATOR_TEST', b: 'ELECTRICAL_LOTO', scope: 'SITE', severity: 'WARN',
    reason: 'Load transfer during the test can reach isolation boundaries; verify the isolation points.', ref: 'OSHA 29 CFR 1910.147' },
  { id: 'R11', a: 'GENERATOR_TEST', b: 'FUEL_TRANSFER', scope: 'ADJACENT', severity: 'WARN',
    reason: 'Running engines next to a fuel delivery; keep separation and a spill watch.', ref: 'NFPA 30' },
  { id: 'R12', a: 'FIRE_SUPPRESSION_IMPAIRMENT', b: 'BATTERY_WORK', scope: 'ZONE', severity: 'WARN',
    reason: 'Battery work with suppression impaired needs a fire watch.', ref: 'NFPA 25 impairment procedures' },
  { id: 'R13', a: 'WORK_AT_HEIGHT', b: 'RAISED_FLOOR_WORK', scope: 'ZONE', severity: 'WARN',
    reason: 'Open floor tiles under ladders or MEWPs.', ref: 'OSHA 29 CFR 1910.22' },
  { id: 'R14', a: 'ELECTRICAL_LOTO', b: 'RAISED_FLOOR_WORK', scope: 'ZONE', severity: 'WARN',
    reason: 'Underfloor work near isolated cabling; confirm which circuits are dead.', ref: 'NFPA 70E' },
  { id: 'R15', a: 'ELECTRICAL_LOTO', b: 'ELECTRICAL_LOTO', scope: 'ZONE', severity: 'WARN',
    reason: 'Two isolations in one room; coordinate lock points so one release cannot energise the other.', ref: 'OSHA 29 CFR 1910.147' },
  // DEPENDENT: "a" is upstream of "b" along the named edge, in any room.
  { id: 'R16', a: 'ENERGISATION', b: 'ELECTRICAL_LOTO', scope: 'DEPENDENT', edge: 'feeds', severity: 'BLOCK',
    reason: 'Switching upstream equipment can back-feed the isolated circuit downstream.', ref: 'OSHA 29 CFR 1910.147(d); NFPA 70E 120' },
  { id: 'R17', a: 'GENERATOR_TEST', b: 'ELECTRICAL_LOTO', scope: 'DEPENDENT', edge: 'feeds', severity: 'BLOCK',
    reason: 'The generator test transfers load onto the path that feeds the isolated equipment.', ref: 'OSHA 29 CFR 1910.147(d); NFPA 110' },
  { id: 'R18', a: 'FIRE_SUPPRESSION_IMPAIRMENT', b: 'HOT_WORK', scope: 'DEPENDENT', edge: 'protects', severity: 'BLOCK',
    reason: 'The impaired system is the one that protects this area, even though it sits elsewhere.', ref: 'NFPA 51B; NFPA 25 ch. 15' },
  { id: 'R19', a: 'COOLING_SHUTDOWN', b: 'BATTERY_WORK', scope: 'DEPENDENT', edge: 'cools', severity: 'WARN',
    reason: 'The cooling unit serving this room is out; battery work raises heat load without spare cooling.', ref: 'Concurrent maintainability (site MOP)' },
];

/** Rules that apply between two hazard types (order-independent). */
export function rulesFor(h1, h2, rules = RULES) {
  return rules.filter((r) => (r.a === h1 && r.b === h2) || (r.a === h2 && r.b === h1));
}
