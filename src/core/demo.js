// Demo scenario for a data centre, built relative to "now" so it always looks live.
import { toZoneInput, fromZoneInput } from './tz.js';

const H = 3600_000;
const iso = (t) => new Date(t).toISOString();

// Wall-clock times are in the site's timezone, so "09:00" is 09:00 on site wherever the demo runs.
function anchors(now, timeZone = 'UTC') {
  const t = new Date(now).getTime();
  const hour = Math.floor(t / H) * H;
  const day = (n, h) => {
    const [date] = toZoneInput(iso(t + n * 24 * H), timeZone).split('T');
    return new Date(fromZoneInput(`${date}T${String(h).padStart(2, '0')}:00`, timeZone)).getTime();
  };
  return { t, hour, day };
}

export const DEMO_PEOPLE = {
  erlich: { id: 'demo:erlich', name: 'Erlich Bachman (Electrical contractor)' },
  gilfoyle: { id: 'demo:gilfoyle', name: 'Bertram Gilfoyle (Critical facilities engineer)' },
  jared: { id: 'demo:jared', name: 'Jared Dunn (Shift lead, safety authority)' },
  bighead: { id: 'demo:bighead', name: 'Nelson Bighetti (Mechanical)' },
  monica: { id: 'demo:monica', name: 'Monica Hall (Fire and life safety)' },
  richard: { id: 'demo:richard', name: 'Richard Hendricks (Night shift electrician)' },
  russ: { id: 'demo:russ', name: 'Russ Hanneman (Fuel and logistics)' },
};

/** Baseline: a normal working day. Everything approved is clear; one request is blocked on purpose. */
export function demoBaseline(now, timeZone) {
  const { hour, day } = anchors(now, timeZone);
  const { erlich, gilfoyle, jared, bighead, richard, russ } = DEMO_PEOPLE;
  return [
    { ref: 'crah', kind: 'permit', hazard: 'WORK_AT_HEIGHT', zoneId: 'MER', equipmentId: 'CRAH-2', start: iso(hour - 7 * H), end: iso(hour - 4 * H),
      summary: 'Replace fan module on CRAH-2', requester: bighead, approver: jared, signOn: true, close: 'Fan module swapped, guards back on, area clear' },
    { ref: 'hotwork', kind: 'permit', hazard: 'HOT_WORK', zoneId: 'DH1', start: iso(hour - H), end: iso(hour + 5 * H),
      summary: 'Weld cable-tray support brackets, row C', requester: erlich, approver: jared, sop: 'hot-work', signOn: true,
      handover: { to: richard, note: 'Row C brackets 1-6 welded. Fire watch posted until 30 min after last cut. Extinguisher at C7.' } },
    { ref: 'loto', kind: 'permit', hazard: 'ELECTRICAL_LOTO', zoneId: 'DH1', equipmentId: 'PDU-A3', start: iso(hour - H), end: iso(hour + 4 * H),
      summary: 'Isolate PDU-A3 for breaker replacement', requester: gilfoyle, approver: jared, signOn: true, locks: [{ equipmentId: 'PDU-A3', label: 'PDU A3: main incomer', lockNo: 'L-112' }, { equipmentId: 'BW-4', label: 'Busway BW-4: tap-off CB-7 to PDU A3', lockNo: 'L-113' }] },
    { ref: 'chiller', kind: 'permit', hazard: 'COOLING_SHUTDOWN', zoneId: 'CHL', equipmentId: 'CH-2', start: iso(day(2, 14)), end: iso(day(2, 18)),
      summary: 'Chiller CH-2 compressor overhaul', requester: bighead, approver: jared },
    { ref: 'height', kind: 'permit', hazard: 'WORK_AT_HEIGHT', zoneId: 'LOAD', start: iso(day(1, 7)), end: iso(day(1, 10)),
      summary: 'Replace high-bay lighting, Loading Bay', requester: erlich, approver: jared },
    { ref: 'battery', kind: 'permit', hazard: 'BATTERY_WORK', zoneId: 'UPS', start: iso(day(1, 9)), end: iso(day(1, 12)),
      summary: 'Replace VRLA battery string 4 on UPS-1', equipmentId: 'UPS-1', requester: erlich },
    { ref: 'bund', kind: 'permit', hazard: 'HOT_WORK', zoneId: 'FUEL', start: iso(day(1, 10)), end: iso(day(1, 13)),
      summary: 'Weld repair to bund access ladder, FT-1', requester: bighead },
    { ref: 'diesel', kind: 'workorder', hazard: 'FUEL_TRANSFER', zoneId: 'FUEL', start: iso(day(1, 11)), end: iso(day(1, 12)),
      summary: 'Diesel delivery, 30,000 L to FT-1', requester: russ },
    { ref: 'scan', kind: 'workorder', hazard: 'INSPECTION', zoneId: 'DH2', start: iso(hour), end: iso(hour + 2 * H),
      summary: 'Quarterly thermal scan, Data Hall 2', requester: gilfoyle },
    { ref: 'refrigerant', kind: 'workorder', hazard: 'REFRIGERANT_WORK', zoneId: 'ROOF', start: iso(day(1, 13)), end: iso(day(1, 15)),
      summary: 'Top up refrigerant on dry cooler DC-3', requester: bighead },
  ];
}

/** A building-system report that is live when the demo loads. */
export const DEMO_SIGNAL = { source: 'Fire panel FP-1', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', target: 'LOAD', summary: 'Detector loop 3 isolated for cleaning (Loading Bay)' };

/** Scripted site changes that happen after approval. Each one should pull a permit. */
export const DEMO_EVENTS = {
  fire: {
    title: 'Fire team isolates the DH1 pre-action valve',
    explain: 'The valve sits in the Mechanical Room, but it protects Data Hall 1, where hot work is running.',
    build: (now) => {
      const { t } = anchors(now);
      return { kind: 'workorder', hazard: 'FIRE_SUPPRESSION_IMPAIRMENT', zoneId: 'MER', equipmentId: 'PA-DH1', start: iso(t + 0.5 * H), end: iso(t + 3 * H),
        summary: 'Isolate pre-action sprinkler zone DH1-PA2 for valve replacement', requester: DEMO_PEOPLE.monica };
    },
  },
  generator: {
    title: 'Planner books a generator load-bank test for Thursday',
    explain: 'The test lands inside the chiller shutdown approved two days ahead.',
    build: (now, timeZone) => {
      const { day } = anchors(now, timeZone);
      return { kind: 'workorder', hazard: 'GENERATOR_TEST', zoneId: 'GEN', equipmentId: 'GEN-1', start: iso(day(2, 16)), end: iso(day(2, 17)),
        summary: 'Monthly generator load-bank test, GEN-1', requester: DEMO_PEOPLE.gilfoyle };
    },
  },
  energise: {
    title: 'Switching scheduled on busway BW-4',
    explain: 'BW-4 is in Electrical Room A. It feeds PDU-A3 in Data Hall 1, which is locked out.',
    build: (now) => {
      const { hour } = anchors(now);
      return { kind: 'workorder', hazard: 'ENERGISATION', zoneId: 'ERA', equipmentId: 'BW-4', start: iso(hour + 2 * H), end: iso(hour + 3 * H),
        summary: 'Re-energise busway BW-4 after maintenance', requester: DEMO_PEOPLE.erlich };
    },
  },
};
