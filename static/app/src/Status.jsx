import React, { useEffect, useState } from 'react';
import { router } from '@forge/bridge';
import { call } from './lib.js';

// Confluence macro: what PermitLock says about the site right now, straight from Jira.
const ORDER = ['SUSPENDED', 'LOCKS APPLIED', 'ACTIVE', 'READY', 'REQUESTED', 'SCHEDULED'];
const LABEL = { SUSPENDED: 'Pulled (stop work)', 'LOCKS APPLIED': 'Locks applied', ACTIVE: 'Signed on', READY: 'Ready', REQUESTED: 'Awaiting approval', SCHEDULED: 'Scheduled work' };

export default function Status() {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    const load = () => call('sitePermits').then(setRows).catch((e) => setErr(e.message));
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);
  if (err) return <div className="error">PermitLock status unavailable: {err}</div>;
  if (!rows) return <div className="muted">Loading PermitLock status…</div>;
  const live = rows.filter((r) => ORDER.includes(r.state)).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  return (
    <div className="status-macro">
      <strong>PermitLock: live work</strong> <span className="muted small">refreshes every minute</span>
      {live.length === 0 && <div className="muted">No live permits or work orders.</div>}
      <table>
        <tbody>
          {live.map((r) => (
            <tr key={r.key} className={`state-${r.state.replace(' ', '-')}`}>
              <td><span className="state-pill">{LABEL[r.state]}</span></td>
              <td><a href="#" onClick={(e) => { e.preventDefault(); router.open(`/browse/${r.key}`); }}>{r.key}</a> {r.summary}</td>
              <td className="muted small">{[r.zoneId, r.hazard?.replace(/_/g, ' ').toLowerCase()].filter(Boolean).join(' · ')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
