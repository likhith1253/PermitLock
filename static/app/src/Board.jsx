import React, { useEffect, useRef, useState } from 'react';
import Panel, { Verdict, WorkForm } from './Panel.jsx';
import { call, when, ago, windowText, ms, time, day, isDemo, relationText, toLocalInput, fromLocalInput } from './lib.js';

const H = 3600_000;
const RANGE_BACK = 6 * H;
const RANGE_AHEAD = 72 * H;

// What each person should act on first: unconfirmed stops (everyone), their own permits, then approvals.
function NeedsYou({ items, me, now, open }) {
  const inWindow = (i) => ms(i.start) <= ms(now) && ms(now) < ms(i.end);
  const groups = [
    ['Stop not confirmed', 'danger', items.filter((i) => i.status === 'suspended' && i.suspension?.stopConfirmed === false)],
    ['Isolation to verify', 'danger', items.filter((i) => i.locks === 'applied' && i.isolation && !i.isolation.verifiedAt && i.isolation.appliedBy !== me)],
    ['Handover for you to accept', '', items.filter((i) => i.handoverTo && i.handoverTo === me)],
    ['Your permits: sign on now', '', items.filter((i) => i.requestedBy === me && i.status === 'approved' && inWindow(i))],
    ['Your permits: signed on', '', items.filter((i) => (i.signedOnBy || i.requestedBy) === me && i.status === 'active')],
    ['Awaiting approval', '', items.filter((i) => i.kind === 'permit' && i.status === 'requested' && i.requestedBy !== me)],
  ].filter(([, , list]) => list.length);
  if (!groups.length) return null;
  return (
    <section className="card needs-you" aria-label="Needs you">
      <h3>Needs you</h3>
      {groups.map(([title, tone, list]) => (
        <div key={title} className={`needs-group ${tone}`}>
          <h4>{title} ({list.length})</h4>
          <ul>
            {list.map((i) => (
              <li key={i.key}>
                <button className="link" onClick={() => open(i.key)}>{i.key}</button> {i.summary}
                <span className="muted small"> · {i.zoneName} · {windowText(i, now)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

const ALERT_TITLE = {
  NEW_WARNING: 'New warning', ACTIVATED: 'Permit active', EXPIRED: 'Permit expired', SOP_UNVERIFIED: 'Check the procedure',
  ESCALATED: 'Stop not confirmed', OVERRUN: 'Work overran', WINDOW_OPEN: 'Ready to sign on', SIGNED_OFF: 'Signed off, record filed',
};

export default function Board() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [offsetH, setOffsetH] = useState(0); // map time = now + offset
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(null);
  const [planning, setPlanning] = useState(false);
  const atRef = useRef(null);

  const load = async () => {
    try {
      const b = await call('getBoard', { at: atRef.current });
      setData(b);
      setErr(null);
    } catch (e) {
      setErr(e.message);
    }
  };

  useEffect(() => {
    load();
    const t = setInterval(load, isDemo() ? 3000 : 15000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    atRef.current = data ? new Date(ms(data.now) + offsetH * H).toISOString() : null;
    if (data) load();
  }, [offsetH]);

  const run = async (label, fn) => {
    setBusy(label);
    try {
      const b = await fn();
      if (b?.items) setData(b);
      else await load();
      setErr(null);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(null);
    }
  };

  if (!data) return <div className="loading">{err ? `Could not load PermitLock: ${err}` : 'Loading site…'}</div>;

  const live = data.items.filter((i) => !['closed', 'expired', 'cancelled', 'done'].includes(i.status));
  const stats = {
    active: live.filter((i) => i.status === 'active').length,
    approved: live.filter((i) => i.status === 'approved').length,
    suspended: live.filter((i) => i.status === 'suspended').length,
    pending: live.filter((i) => i.status === 'requested').length,
    conflicts: data.upcoming.length,
  };

  return (
    <div className="board">
      {data.syncError && <div className="banner warn small">Last Jira sync problem ({data.syncError.key}, {time(data.syncError.at)}): {data.syncError.message} <button className="link small" onClick={() => run('dismiss', () => call('dismissSyncError'))}>Dismiss</button></div>}
      <header className="board-header">
        <div className="brand">
          <img src="./logo.svg" alt="" width="28" height="28" />
          <div>
            <h1>PermitLock</h1>
            <div className="muted small">{data.site.name} · monitoring live · last check {time(data.now)} · times in {data.timezone || "local time"}</div>
          </div>
        </div>
        <p className="muted small summary-line">
          {stats.active} signed on · {stats.approved} ready · {stats.pending} awaiting approval · {stats.suspended} pulled · {stats.conflicts} conflicts ahead
        </p>
      </header>

      <NeedsYou items={live} me={data.me} now={data.now} open={setSelected} />

      {err && <div className="error">{err}</div>}

      {data.items.length === 0 && (
        <div className="empty card">
          <h2>Permit systems check once. PermitLock keeps watching.</h2>
          <p>Every permit is re-checked against the whole site whenever work is added or moved, whenever a procedure changes and every five minutes. If the world around a permit changes, PermitLock pulls it and tells the people doing the work.</p>
          <p className="muted">Load a realistic data-centre day to see it in action. This creates demo issues in your Jira project.</p>
          <button className="primary" disabled={!!busy} onClick={() => run('seed', () => call('seedDemo'))}>{busy === 'seed' ? 'Setting up…' : 'Load demo data centre'}</button>
        </div>
      )}

      {data.items.length > 0 && (
        <div className="grid">
          <section className="card map-card">
            <div className="card-head">
              <h3>Site at {offsetH === 0 ? 'this moment' : when(data.at, data.now)}</h3>
              <Legend />
            </div>
            <div className="map-scroll"><ZoneMap data={data} onPick={(key) => setSelected(key)} /></div>
            <div className="slider">
              <input type="range" min={0} max={72} step={1} value={offsetH} onChange={(e) => setOffsetH(Number(e.target.value))} aria-label="View the site at a future time" />
              <div className="slider-labels">
                <span>Now</span>
                <strong>{offsetH === 0 ? 'Live' : `+${offsetH} h · ${when(data.at, data.now)}`}</strong>
                <span>+72 h</span>
              </div>
            </div>
          </section>

          <section className="card alerts-card">
            <div className="card-head"><h3>Live alerts</h3></div>
            {data.alerts.length === 0 && <div className="muted">Nothing yet. Alerts appear the moment a permit is pulled, warned, opened or expires.</div>}
            <ul className="alerts">
              {data.alerts.map((a) => (
                <li key={a.id} className={`alert a-${a.severity}`} onClick={() => setSelected(a.key)}>
                  <div className="alert-head">
                    <strong>{a.type === 'SUSPENDED' ? (a.wasActive ? 'STOP WORK' : 'Permit pulled') : ALERT_TITLE[a.type] || a.type}</strong>
                    <span className="muted small">{ago(a.at, data.now)}</span>
                  </div>
                  <div><strong>{a.key}</strong> {a.summary}</div>
                  {a.causedBy?.length > 0 && <div className="small">Caused by {a.causedBy.join(', ')}</div>}
                  {a.type === 'SUSPENDED' && <div className="small muted">{a.delivery?.ok === false ? 'Jira notification failed: ' + a.delivery.failures[0] : 'Comment posted, label added, holder and approver notified in Jira'}</div>}
                </li>
              ))}
            </ul>
          </section>

          <section className="card timeline-card">
            <div className="card-head">
              <h3>Schedule by zone</h3>
              <span className="muted small">Shaded bands are conflicts. Click any bar for details.</span>
            </div>
            <div className="timeline-scroll"><Timeline data={data} at={data.at} onPick={(key) => setSelected(key)} /></div>
          </section>

          <section className="card conflicts-card">
            <div className="card-head"><h3>Conflicts ahead</h3><span className="muted small">{data.upcoming.length} found across the next days</span></div>
            {data.upcoming.length === 0 && <div className="muted">No conflicts between approved or scheduled work.</div>}
            <table className="table">
              <tbody>
                {data.upcoming.map((c) => (
                  <tr key={c.key + c.id} onClick={() => setSelected(c.key)}>
                    <td><Verdict verdict={c.severity} small /></td>
                    <td className="nowrap">{windowText(c.window, data.now)}</td>
                    <td><strong>{c.key}</strong> {c.summary}<div className="muted small">vs <strong>{c.otherKey}</strong> {c.otherSummary} · {relationText(c.relation, c)}</div></td>
                    <td className="small">{c.reason}<div className="ref">{c.ref}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="card plan-card">
            <div className="card-head">
              <h3>Plan work</h3>
              <button className="link" onClick={() => setPlanning(!planning)}>{planning ? 'Hide' : 'Check a zone and time window'}</button>
            </div>
            {planning ? (
              isDemo() ? (
                <WorkForm data={data} showSummary submitLabel="Create issue and register"
                  onSubmit={async (input) => {
                    const key = await window.__permitlockDemo.createIssue(input.summary);
                    await call('register', { key, input });
                    setPlanning(false);
                    setSelected(key);
                    await load();
                  }} />
              ) : (
                <>
                  <p className="muted small">See the verdict before booking. To request a permit, open a Jira issue and register it from the PermitLock panel.</p>
                  <WorkForm data={data} submitLabel="Check" onSubmit={async () => {}} />
                </>
              )
            ) : <p className="muted small">Pick a zone, a type of work and a window to see every conflict before you book it.</p>}
          </section>

          {(isDemo() || data.items.some((i) => i.demo)) && <section className="card demo-card">
            <div className="card-head"><h3>Demo: change the site after approval</h3></div>
            <p className="muted small">Each button creates a real work order. Watch PermitLock pull the affected permit.</p>
            <div className="demo-buttons">
              <DemoButton busy={busy} id="fire" title="Fire team isolates the DH1 pre-action valve" sub="The valve is in the Mechanical Room, but it protects Data Hall 1, where hot work is running" run={run} />
              <DemoButton busy={busy} id="energise" title="Switching booked on busway BW-4" sub="BW-4 feeds PDU-A3 in Data Hall 1, which is locked out right now" run={run} />
              <DemoButton busy={busy} id="generator" title="Generator test booked for two days ahead" sub="Lands inside an approved chiller shutdown" run={run} />
            </div>
            {isDemo() && <DemoClock busy={busy} run={run} />}
            <button className="link small" disabled={!!busy} onClick={() => run('seed', () => call('seedDemo'))}>Reset demo data</button>
            {isDemo() && <> · <a className="small" href="#status">Confluence shift handover macro</a> · <a className="small" href="#admin">Settings page</a></>}
          </section>}
        </div>
      )}

      {selected && (
        <div className="drawer-backdrop" onClick={() => setSelected(null)}>
          <aside className="drawer" onClick={(e) => e.stopPropagation()}>
            <Panel issueKey={selected} onChanged={load} onClose={() => setSelected(null)} />
          </aside>
        </div>
      )}
    </div>
  );
}


function DemoButton({ id, title, sub, busy, run }) {
  return (
    <button className="demo-btn" disabled={!!busy} onClick={() => run(id, () => call('simulate', { event: id }))}>
      <strong>{busy === id ? 'Creating work order…' : title}</strong>
      <span>{sub}</span>
    </button>
  );
}

function DemoClock({ busy, run }) {
  const d = window.__permitlockDemo;
  return (
    <div className="demo-clock">
      <span className="muted small">Local demo · simulated time {when(d.now())}</span>
      <button disabled={!!busy} onClick={() => run('t', () => d.advance(1))}>+1 hour</button>
      <button disabled={!!busy} onClick={() => run('t', () => d.advance(6))}>+6 hours</button>
      <button disabled={!!busy} onClick={() => run('sop', () => d.revisePage('hot-work'))}>Revise hot-work SOP</button>
    </div>
  );
}

function Legend() {
  return (
    <div className="legend small">
      <span><i className="z-idle" /> idle</span>
      <span><i className="z-work" /> work, clear</span>
      <span><i className="z-warn" /> warning</span>
      <span><i className="z-block" /> blocked / pulled</span>
    </div>
  );
}

function ZoneMap({ data, onPick }) {
  const byKey = Object.fromEntries(data.items.map((i) => [i.key, i]));
  return (
    <svg className="zonemap" viewBox="0 0 1000 560" role="img" aria-label="Site zone map">
      {data.site.adjacency.map(([a, b]) => {
        const za = data.zones.find((z) => z.id === a)?.rect;
        const zb = data.zones.find((z) => z.id === b)?.rect;
        if (!za || !zb) return null;
        return <line key={a + b} x1={za.x + za.w / 2} y1={za.y + za.h / 2} x2={zb.x + zb.w / 2} y2={zb.y + zb.h / 2} className="adj" />;
      })}
      <defs>
        <marker id="dep-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="dep-head" /></marker>
      </defs>
      {data.zones.map((z) => {
        const work = z.work.map((k) => byKey[k]).filter(Boolean);
        return (
          <g key={z.id} className={`zone z-${z.state}${z.locked ? ' z-locked' : ''}`}>
            <rect x={z.rect.x} y={z.rect.y} width={z.rect.w} height={z.rect.h} rx="10" />
            {z.locked && <text x={z.rect.x + z.rect.w - 14} y={z.rect.y + 26} textAnchor="end" className="lock-tag">LOCKS ON</text>}
            <text x={z.rect.x + 14} y={z.rect.y + 26} className="zone-name">{z.name}</text>
            <text x={z.rect.x + 14} y={z.rect.y + 44} className="zone-kind">{z.id} · {z.kind}</text>
            {work.slice(0, 3).map((w, i) => (
              <text key={w.key} x={z.rect.x + 14} y={z.rect.y + 72 + i * 22} className={`zone-work w-${w.status}`} role="button" tabIndex={0}
                aria-label={`Open ${w.key}`} onClick={() => onPick(w.key)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onPick(w.key))}>
                {w.status === 'suspended' ? '⛔ ' : w.kind === 'permit' ? '● ' : '○ '}{w.signal ? `${w.source}:` : w.key} {data.hazards[w.hazard]?.label}
              </text>
            ))}
            {work.length > 3 && <text x={z.rect.x + 14} y={z.rect.y + 132} className="zone-kind">+{work.length - 3} more</text>}
          </g>
        );
      })}
      {/* Conflicts found through power, cooling or fire-protection links: draw the link itself. */}
      {data.items.flatMap((i) => i.conflicts.filter((c) => c.relation === 'dependent' && c.otherZoneId !== i.zoneId).map((c) => [i, c])).filter(([i, c], n, all) => all.findIndex(([j, d]) => [j.key, d.otherKey].sort().join() === [i.key, c.otherKey].sort().join()) === n).map(([i, c]) => {
        const up = c.upstreamKey === i.key;
        const from = data.zones.find((z) => z.id === (up ? i.zoneId : c.otherZoneId))?.rect;
        const to = data.zones.find((z) => z.id === (up ? c.otherZoneId : i.zoneId))?.rect;
        if (!from || !to) return null;
        const [x1, y1, x2, y2] = [from.x + from.w / 2, from.y + from.h - 20, to.x + to.w / 2, to.y + to.h - 20];
        return (
          <g key={i.key + c.otherKey} className={`dep dep-${c.severity}`}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} markerEnd="url(#dep-arrow)" />
            <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 8} textAnchor="middle" className="dep-label">{c.edge}<title>{c.edge}: {up ? i.key : c.otherKey} → {up ? c.otherKey : i.key}</title></text>
          </g>
        );
      })}
    </svg>
  );
}

function Timeline({ data, at, onPick }) {
  const now = ms(data.now);
  const t0 = now - RANGE_BACK;
  const t1 = now + RANGE_AHEAD;
  const L = 150;
  const W = 1000;
  const rowH = 30;
  const x = (t) => L + ((Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0)) * (W - L - 10);
  const zones = data.site.zones.filter((z) => data.items.some((i) => i.zoneId === z.id));
  const rows = zones.length ? zones : data.site.zones.slice(0, 3);
  const height = 30 + rows.length * rowH;
  const ticks = [];
  // Midnight and noon at the site, not in the viewer's timezone.
  const midnight = ms(fromLocalInput(`${toLocalInput(new Date(t0).toISOString()).slice(0, 10)}T00:00`));
  for (let t = midnight; t < t1; t += 12 * H) if (t >= t0) ticks.push(t);

  return (
    <svg className="timeline" viewBox={`0 0 ${W} ${height}`}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={20} y2={height} className="tick" />
          <text x={x(t) + 3} y={14} className="tick-label">{toLocalInput(new Date(t).toISOString()).endsWith('T00:00') ? day(new Date(t).toISOString()) : time(new Date(t).toISOString())}</text>
        </g>
      ))}
      {rows.map((z, r) => {
        const y = 24 + r * rowH;
        const items = data.items.filter((i) => i.zoneId === z.id && ms(i.end) > t0 && ms(i.start) < t1);
        const conflictBands = items.flatMap((i) => i.conflicts.map((c) => ({ ...c, from: i.key })));
        return (
          <g key={z.id}>
            <text x={8} y={y + 19} className="row-label">{z.name}</text>
            <line x1={L} x2={W} y1={y + rowH} y2={y + rowH} className="row-line" />
            {conflictBands.map((c, i) => (
              <rect key={i} x={x(ms(c.window.start))} width={Math.max(2, x(ms(c.window.end)) - x(ms(c.window.start)))} y={y + 1} height={rowH - 2} className={`band b-${c.severity}`} />
            ))}
            {items.map((i) => (
              <g key={i.key} onClick={() => onPick(i.key)} className="bar-g">
                <rect x={x(ms(i.start))} width={Math.max(4, x(ms(i.end)) - x(ms(i.start)))} y={y + 6} height={rowH - 12} rx="4" className={`bar k-${i.kind} s-${i.status}`} />
                <title>{`${i.key} ${i.summary}\n${i.hazardLabel} · ${windowText(i, data.now)} · ${i.status}`}</title>
                {x(ms(i.end)) - x(ms(i.start)) > 60 && <text x={x(ms(i.start)) + 5} y={y + 19} className="bar-label">{i.signal ? i.source : i.key}</text>}
              </g>
            ))}
          </g>
        );
      })}
      <line x1={x(now)} x2={x(now)} y1={18} y2={height} className="now-line" />
      <text x={x(now) + 3} y={height - 4} className="now-label">now</text>
      {ms(at) !== now && <line x1={x(ms(at))} x2={x(ms(at))} y1={18} y2={height} className="at-line" />}
    </svg>
  );
}
