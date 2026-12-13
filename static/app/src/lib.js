import { invoke } from '@forge/bridge';
import { toZoneInput, fromZoneInput, sameDayIn } from '../../../src/core/tz.js';

// The site's timezone, sent by the server with board and issue data. Undefined = the browser's own.
let siteZone;

export async function call(name, payload) {
  const res = await invoke(name, payload);
  if (res && res.error) {
    const err = new Error(res.error);
    err.code = res.code;
    throw err;
  }
  if (res && typeof res.timezone === 'string') siteZone = res.timezone;
  return res;
}

export const isDemo = () => typeof window !== 'undefined' && !!window.__permitlockDemo;

const fmt = (opts) => new Intl.DateTimeFormat(undefined, { ...opts, timeZone: siteZone });

export const ms = (iso) => new Date(iso).getTime();
export const time = (iso) => fmt({ hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
export const day = (iso) => fmt({ weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(iso));
const zoneOk = () => !!siteZone;
const sameDay = (a, b) => (zoneOk() ? sameDayIn(a, b, siteZone) : new Date(a).toDateString() === new Date(b).toDateString());

export function when(iso, nowIso) {
  return sameDay(iso, nowIso || Date.now()) ? `Today ${time(iso)}` : `${day(iso)} ${time(iso)}`;
}

export function windowText(a, nowIso) {
  return `${when(a.start, nowIso)} – ${sameDay(a.start, a.end) ? time(a.end) : when(a.end, nowIso)}`;
}

export function ago(iso, nowIso) {
  const m = Math.round((ms(nowIso) - ms(iso)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

export const STATUS_LABEL = {
  requested: 'Awaiting approval', approved: 'Ready', active: 'Signed on', suspended: 'Suspended',
  closed: 'Signed off', expired: 'Expired', cancelled: 'Cancelled', scheduled: 'Scheduled', done: 'Done',
};

const EDGE_TEXT = { feeds: 'electrically upstream', cools: 'its cooling', protects: 'its fire protection' };
export const relationText = (r, c = {}) => (r === 'same' ? 'same zone' : r === 'adjacent' ? 'adjacent zone' : r === 'dependent' ? `connected: ${EDGE_TEXT[c.edge] || c.edge}` : 'elsewhere on site');

// <input type="datetime-local"> is wall time without seconds: read and write it in site time.
export const zoneName = () => siteZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
export const toLocalInput = (iso) => toZoneInput(iso, zoneName());
export const fromLocalInput = (v) => fromZoneInput(v, zoneName());
