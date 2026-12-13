// Site-timezone helpers. Everyone on a shift sees and enters site time, wherever their laptop is.

const partsIn = (date, timeZone) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(date)
      .map((x) => [x.type, x.value]),
  );
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
};

// Minutes the zone is ahead of UTC at that instant.
const offsetMin = (date, timeZone) => {
  const p = partsIn(date, timeZone);
  return Math.round((Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(date.getTime() / 1000) * 1000) / 60000);
};

const pad = (n) => String(n).padStart(2, '0');

/** ISO instant -> "YYYY-MM-DDTHH:mm" wall time in the zone (for <input type="datetime-local">). */
export function toZoneInput(iso, timeZone) {
  const p = partsIn(new Date(iso), timeZone);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

/** "YYYY-MM-DDTHH:mm" wall time in the zone -> ISO instant. */
export function fromZoneInput(value, timeZone) {
  const [date, t] = value.split('T');
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = t.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  // Two passes settle the offset across a DST change.
  let at = guess - offsetMin(new Date(guess), timeZone) * 60000;
  at = guess - offsetMin(new Date(at), timeZone) * 60000;
  return new Date(at).toISOString();
}

/** Same calendar day in the zone? */
export const sameDayIn = (a, b, timeZone) => {
  const x = partsIn(new Date(a), timeZone);
  const y = partsIn(new Date(b), timeZone);
  return x.y === y.y && x.mo === y.mo && x.d === y.d;
};
