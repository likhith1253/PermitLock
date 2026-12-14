import React, { useEffect, useState } from 'react';
import { router } from '@forge/bridge';
import { call, when, isDemo } from './lib.js';

// Confluence macro: what PermitLock says about the site right now, straight from Jira.
const ORDER = ['SUSPENDED', 'LOCKS APPLIED', 'ACTIVE', 'READY', 'REQUESTED', 'SCHEDULED'];
const LABEL = { SUSPENDED: 'Pulled (stop work)', 'LOCKS APPLIED': 'Locks applied', ACTIVE: 'Signed on', READY: 'Ready', REQUESTED: 'Awaiting approval', SCHEDULED: 'Scheduled work' };

// What the incoming shift must know about each job, in the order they need it.
const notes = (r) => [
  r.stopUnconfirmed && 'Stop not confirmed: check the work has stopped',
  r.pulledFor && `Pulled: ${r.pulledFor}`,
  r.isolationUnverified && 'Isolation not verified: nobody has proved it dead',
  r.locksSince && `Locks on since ${when(r.locksSince)}${r.locks ? `: ${r.locks}` : ''}`,
  r.holder && `Held by ${r.holder}${r.end ? ` until ${when(r.end)}` : ''}`,
  r.handoverTo && `Handover to ${r.handoverTo} waiting: ${r.handoverNote}`,
].filter(Boolean);
const attention = (r) => r.stopUnconfirmed || !!r.handoverTo || r.isolationUnverified;

export default function Status() {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    const load = () => call('sitePermits').then((r) => setRows(r.rows)).catch((e) => setErr(e.message));
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);
  if (err) return <div className="error">PermitLock status unavailable: {err}</div>;
  if (!rows) return <div className="muted">Loading PermitLock status…</div>;
  const live = rows.filter((r) => ORDER.includes(r.state)).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  return (
    <div className="status-macro">
      {isDemo() && <p className="small"><a href="#">← Back to the board</a> · Preview of the Confluence macro</p>}
      <strong>PermitLock: shift handover</strong> <span className="muted small">live from Jira, refreshed {when(new Date().toISOString())}</span>
      {live.some(attention) && <div className="banner danger small" role="alert">Before you hand over: {live.filter(attention).map((r) => r.key).join(', ')} {live.filter(attention).length === 1 ? 'needs' : 'need'} someone on site to act.</div>}
      {live.length === 0 && <div className="muted">No live permits or work orders.</div>}
      <table>
        <tbody>
          {live.map((r) => (
            <tr key={r.key} className={`state-${r.state.replace(' ', '-')}`}>
              <td><span className="state-pill">{LABEL[r.state]}</span></td>
              <td><a href="#" onClick={(e) => { e.preventDefault(); router.open(`/browse/${r.key}`); }}>{r.key}</a> {r.summary}</td>
              <td className="muted small">{[r.zoneId, r.hazard?.replace(/_/g, ' ').toLowerCase()].filter(Boolean).join(' · ')}</td>
              <td className="small">{notes(r).map((n) => <div key={n}>{n}</div>)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
