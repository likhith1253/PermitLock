// Demo scenario for a data centre, built relative to "now" so it always looks live.

const H = 3600_000;
const iso = (t) => new Date(t).toISOString();

function anchors(now) {
  const t = new Date(now).getTime();
  // Local clock time, so "14:00" means 14:00 where the demo runs (UTC on Forge servers).
  const hour = new Date(t).setMinutes(0, 0, 0);
  const day = (n, h) => {
    const d = new Date(hour);
    d.setDate(d.getDate() + n);
    d.setHours(h, 0, 0, 0);
    return d.getTime();
  };
  return { t, hour, day };
}

export const DEMO_PEOPLE = {
  ravi: { id: 'demo:ravi', name: 'Ravi Kumar (Electrical contractor)' },
  sam: { id: 'demo:sam', name: 'Sam Okafor (Critical facilities)' },
  priya: { id: 'demo:priya', name: 'Priya Nair (Shift lead, safety authority)' },
  mei: { id: 'demo:mei', name: 'Mei Chen (Mechanical)' },
};

/** Baseline: a normal working day, everything approved is clear. */
export function demoBaseline(now) {
  const { hour, day } = anchors(now);
  const { ravi, sam, priya, mei } = DEMO_PEOPLE;
  return [
    { ref: 'hotwork', kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: iso(hour - H), end: iso(hour + 5 * H),
      summary: 'Weld cable-tray support brackets, row C', requester: ravi, approver: priya, sop: 'hot-work', signOn: true },
    { ref: 'loto', kind: 'permit', hazard: 'ELECTRICAL_LOTO', zoneId: 'DH1', equipmentId: 'PDU-A3', start: iso(hour - H), end: iso(hour + 4 * H),
      summary: 'Isolate PDU-A3 for breaker replacement', requester: sam, approver: priya, signOn: true, locks: 'Breaker CB-7 locked off, lock L-112' },
    { ref: 'chiller', kind: 'permit', hazard: 'COOLING_SHUTDOWN', zoneId: 'CHL', equipmentId: 'CH-2', start: iso(day(2, 14)), end: iso(day(2, 18)),
      summary: 'Chiller CH-2 compressor overhaul', requester: mei, approver: priya },
    { ref: 'battery', kind: 'permit', hazard: 'BATTERY_WORK', zoneId: 'UPS', start: iso(day(1, 9)), end: iso(day(1, 12)),
      summary: 'Replace VRLA battery string 4 on UPS-1', equipmentId: 'UPS-1', requester: ravi },
    { ref: 'scan', kind: 'workorder', hazard: 'INSPECTION', zoneId: 'DH2', start: iso(hour), end: iso(hour + 2 * H),
      summary: 'Quarterly thermal scan, Data Hall 2', requester: sam },
    { ref: 'refrigerant', kind: 'workorder', hazard: 'REFRIGERANT_WORK', zoneId: 'ROOF', start: iso(day(1, 13)), end: iso(day(1, 15)),
      summary: 'Top up refrigerant on dry cooler DC-3', requester: mei },
  ];
}

/** Scripted site changes that happen after approval. Each one should pull a permit. */
export const DEMO_EVENTS = {
  fire: {
    title: 'Fire team isolates the DH1 pre-action valve',
    explain: 'The valve sits in the Mechanical Room, but it protects Data Hall 1, where hot work is running.',
    build: (now) => {
      const { t } = anchors(now);
      return { kind: 'workorder', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', zoneId: 'MER', equipmentId: 'PA-DH1', start: iso(t + 0.5 * H), end: iso(t + 3 * H),
        summary: 'Isolate pre-action sprinkler zone DH1-PA2 for valve replacement', requester: DEMO_PEOPLE.mei };
    },
  },
  generator: {
    title: 'Planner books a generator load-bank test for Thursday',
    explain: 'The test lands inside the chiller shutdown approved two days ahead.',
    build: (now) => {
      const { day } = anchors(now);
      return { kind: 'workorder', hazard: 'GENERATOR_TEST', zoneId: 'GEN', equipmentId: 'GEN-1', start: iso(day(2, 16)), end: iso(day(2, 17)),
        summary: 'Monthly generator load-bank test, GEN-1', requester: DEMO_PEOPLE.sam };
    },
  },
  energise: {
    title: 'Switching scheduled on busway BW-4',
    explain: 'BW-4 is in Electrical Room A. It feeds PDU-A3 in Data Hall 1, which is locked out.',
    build: (now) => {
      const { hour } = anchors(now);
      return { kind: 'workorder', hazard: 'ENERGISATION', zoneId: 'ERA', equipmentId: 'BW-4', start: iso(hour + 2 * H), end: iso(hour + 3 * H),
        summary: 'Re-energise busway BW-4 after maintenance', requester: DEMO_PEOPLE.ravi };
    },
  },
};
