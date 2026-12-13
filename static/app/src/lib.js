import { invoke } from '@forge/bridge';

export async function call(name, payload) {
  const res = await invoke(name, payload);
  if (res && res.error) {
    const err = new Error(res.error);
    err.code = res.code;
    throw err;
  }
  return res;
}

export const isDemo = () => typeof window !== 'undefined' && !!window.__permitlockDemo;

const fmt = (opts) => new Intl.DateTimeFormat(undefined, opts);
const timeF = fmt({ hour: '2-digit', minute: '2-digit' });
const dayF = fmt({ weekday: 'short', day: 'numeric', month: 'short' });

export const ms = (iso) => new Date(iso).getTime();
export const time = (iso) => timeF.format(new Date(iso));
export const day = (iso) => dayF.format(new Date(iso));

export function when(iso, nowIso) {
  const d = new Date(iso);
  const n = new Date(nowIso || Date.now());
  const sameDay = d.toDateString() === n.toDateString();
  return sameDay ? `Today ${time(iso)}` : `${day(iso)} ${time(iso)}`;
}

export function windowText(a, nowIso) {
  const sameDay = new Date(a.start).toDateString() === new Date(a.end).toDateString();
  return `${when(a.start, nowIso)} – ${sameDay ? time(a.end) : when(a.end, nowIso)}`;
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

// <input type="datetime-local"> works in local time without seconds.
export function toLocalInput(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const fromLocalInput = (v) => new Date(v).toISOString();
