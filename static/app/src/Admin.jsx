import React, { useEffect, useState } from 'react';
import { call, when } from './lib.js';

const SEVERITY_TEXT = { BLOCK: 'Block', WARN: 'Warn', OFF: 'Off' };

export default function Admin() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState('');
  const [tz, setTz] = useState('');
  const [esc, setEsc] = useState(15);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState([]);
  const [changes, setChanges] = useState({});
  const [note, setNote] = useState('');
  const [secret, setSecret] = useState('');

  const load = (d) => {
    setData(d);
    setTz(d.settings.timezone);
    setEsc(d.settings.escalationMinutes);
    setChanges({});
    setNote('');
  };
  const run = async (fn, msg) => {
    setErr('');
    setSaved('');
    try {
      load(await fn());
      setSaved(msg);
    } catch (e) {
      setErr(e.message);
    }
  };
  useEffect(() => {
    call('adminView').then(load).catch((e) => setErr(e.message));
  }, []);
  useEffect(() => {
    if (query.trim().length < 2) return setFound([]);
    const t = setTimeout(() => call('findUsers', { query }).then(setFound).catch(() => setFound([])), 300);
    return () => clearTimeout(t);
  }, [query]);

  if (!data) return <div className="board">{err ? <div className="error">{err}</div> : 'Loading…'}</div>;
  const { settings, rules, hazards } = data;
  const label = (h) => hazards[h]?.label || h;
  const pending = Object.entries(changes).filter(([id, sev]) => rules.rules.find((r) => r.id === id)?.severity !== sev);

  return (
    <div className="board admin">
      <h1>PermitLock settings</h1>
      {err && <div className="error">{err}</div>}
      {saved && <div className="banner ok small" role="status">{saved}</div>}

      <section className="card">
        <h2>Site</h2>
        <label>Timezone <input value={tz} onChange={(e) => setTz(e.target.value)} placeholder="Europe/London" /></label>
        <label>Re-alert the shift lead every <input type="number" min="5" max="240" value={esc} onChange={(e) => setEsc(e.target.value)} style={{ width: 70 }} /> minutes until a pulled permit is confirmed stopped</label>
        <button className="primary" onClick={() => run(() => call('saveSettings', { timezone: tz, escalationMinutes: Number(esc) }), 'Site settings saved.')}>Save</button>

        <h3>Shift lead</h3>
        <p className="muted small">Gets every escalation when work is pulled and nobody confirms it has stopped.</p>
        <div>Current: <strong>{settings.shiftLeadName || "none set"}</strong>{" "}
          {settings.shiftLead && <button className="link" onClick={() => run(() => call('saveSettings', { shiftLead: null }), 'Shift lead cleared.')}>Clear</button>}
        </div>
        <input aria-label="Find a person" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Type a name to search" />
        {found.map((u) => (
          <button key={u.id} className="link" onClick={() => { setQuery(''); run(() => call('saveSettings', { shiftLead: u.id, shiftLeadName: u.name }), `${u.name} is now shift lead.`); }}>{u.name}</button>
        ))}
      </section>

      <section className="card">
        <h2>Building signals</h2>
        <p className="muted small">Your BMS or fire panel can report a condition here (for example a pre-action valve isolated). PermitLock treats it as live work until the same source reports it cleared, and pulls any permit it conflicts with.</p>
        {data.signals?.url ? <div className="small">Endpoint: <code>{data.signals.url}</code></div> : <div className="muted small">Endpoint URL appears once the app is deployed.</div>}
        <button onClick={async () => {
          if (data.signals?.hasSecret && !window.confirm('Rotating the secret breaks any system still using the old one. Continue?')) return;
          try { const r = await call('rotateSignalSecret'); setSecret(r.secret); setData({ ...data, signals: r }); } catch (e) { setErr(e.message); }
        }}>{data.signals?.hasSecret ? 'Rotate secret' : 'Create secret'}</button>
        {secret && <div className="banner warn small">Copy this now; it is not shown again: <code>{secret}</code></div>}
        <pre className="small">{`POST ${data.signals?.url || '<endpoint>'}
x-permitlock-secret: <secret>
{"source": "Fire panel", "target": "PA-DH1", "hazard": "FIRE_SUPPRESSION_IMPAIRMENT"}
{"source": "Fire panel", "target": "PA-DH1", "hazard": "FIRE_SUPPRESSION_IMPAIRMENT", "cleared": true}`}</pre>
        <p className="muted small">target is a zone (e.g. DH1, ERA) or an equipment id (e.g. PA-DH1, UPS-1).</p>
      </section>

      <section className="card">
        <h2>Conflict rules <span className="muted small">version {rules.version}</span></h2>
        <p className="muted small">A change applies at once: every live permit is re-checked, and any that now conflict are pulled.</p>
        <table className="rules">
          <thead><tr><th>Rule</th><th>Work</th><th>Where</th><th>Why</th><th>Severity</th></tr></thead>
          <tbody>
            {rules.rules.map((r) => (
              <tr key={r.id}>
                <td>{r.id}</td>
                <td>{label(r.a)} + {label(r.b)}</td>
                <td className="small">{r.scope.toLowerCase()}{r.edge ? ` (${r.edge})` : ''}</td>
                <td className="small">{r.reason} <span className="muted">{r.ref}</span></td>
                <td>
                  <select aria-label={`Severity for ${r.id}`} value={changes[r.id] || r.severity} onChange={(e) => setChanges({ ...changes, [r.id]: e.target.value })}>
                    {Object.entries(SEVERITY_TEXT).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {pending.length > 0 && (
          <div className="rule-save">
            <label>Why are you changing {pending.map(([id]) => id).join(', ')}? <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Recorded in the rule history" /></label>
            <button className="primary" disabled={!note.trim()} onClick={() => run(() => call('saveRules', { changes: Object.fromEntries(pending), note }), 'Rules saved and live work re-checked.')}>Save as version {rules.version + 1}</button>
          </div>
        )}

        <h3>History</h3>
        {rules.history.length === 0 && <div className="muted small">The built-in rules have not been changed.</div>}
        <ol className="audit">
          {[...rules.history].reverse().map((h) => (
            <li key={h.version}>
              <strong>v{h.version}</strong> <span className="muted small">{when(h.at, new Date().toISOString())} · {h.by}</span>
              <div className="small">{h.diff.map((d) => `${d.id}: ${SEVERITY_TEXT[d.from]} → ${SEVERITY_TEXT[d.to]}`).join(', ')}. {h.note}</div>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
