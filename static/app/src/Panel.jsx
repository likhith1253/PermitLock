import React, { useEffect, useMemo, useState } from 'react';
import { router } from '@forge/bridge';
import { call, windowText, when, STATUS_LABEL, relationText, toLocalInput, fromLocalInput, isDemo } from './lib.js';

export function Verdict({ verdict, small }) {
  const text = { CLEAR: 'Clear', WARN: 'Warning', BLOCK: 'Blocked' }[verdict] || verdict;
  return <span className={`verdict v-${verdict}${small ? ' small' : ''}`}>{text}</span>;
}

export function Status({ status }) {
  return <span className={`status s-${status}`}>{STATUS_LABEL[status] || status}</span>;
}

export function ConflictCard({ c, now, ack, onAck }) {
  return (
    <div className={`conflict c-${c.severity}${c.pending ? ' pending' : ''}`}>
      <div className="conflict-head">
        <Verdict verdict={c.severity} small />
        <strong>{c.otherKey}</strong>
        <span className="muted">{c.otherSummary}</span>
      </div>
      <div className="conflict-body">
        <div>{c.reason}</div>
        <div className="muted small">
          {relationText(c.relation)} · overlap {windowText(c.window, now)} · <span className="ref">{c.ref}</span>
          {c.pending && ' · not approved yet'}
        </div>
        {onAck && c.severity === 'WARN' && (
          <label className="ack">
            <input type="checkbox" checked={ack} onChange={(e) => onAck(e.target.checked)} /> I've put controls in place for this
          </label>
        )}
      </div>
    </div>
  );
}

function defaultWindow() {
  const start = new Date();
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() + 1);
  return { start: start.toISOString(), end: new Date(start.getTime() + 4 * 3600_000).toISOString() };
}

export function WorkForm({ data, initial, submitLabel, onSubmit, onCancel, showSummary }) {
  const w = defaultWindow();
  const [f, setF] = useState({
    kind: initial?.kind || 'permit', hazard: initial?.hazard || 'HOT_WORK', zoneId: initial?.zoneId || data.site.zones[0].id,
    start: toLocalInput(initial?.start || w.start), end: toLocalInput(initial?.end || w.end), sopPageId: initial?.sopPageId || '', summary: '',
  });
  const [check, setCheck] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  // Live preview: the same engine verdict you will get on submit.
  useEffect(() => {
    if (!f.start || !f.end) return;
    const t = setTimeout(() => {
      call('checkZone', { zoneId: f.zoneId, hazard: f.hazard, start: fromLocalInput(f.start), end: fromLocalInput(f.end) })
        .then((r) => setCheck({ ...r, conflicts: r.conflicts.filter((c) => c.otherKey !== initial?.key) }))
        .catch((e) => setCheck({ error: e.message }));
    }, 250);
    return () => clearTimeout(t);
  }, [f.zoneId, f.hazard, f.start, f.end]);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await onSubmit({ kind: f.kind, hazard: f.hazard, zoneId: f.zoneId, start: fromLocalInput(f.start), end: fromLocalInput(f.end), sopPageId: f.sopPageId.trim() || null, summary: f.summary.trim() });
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  const verdict = check && !check.error ? (check.conflicts.some((c) => c.severity === 'BLOCK') ? 'BLOCK' : check.conflicts.length ? 'WARN' : 'CLEAR') : null;
  return (
    <form className="form" onSubmit={submit}>
      {showSummary && (
        <label className="field wide">What is the work?
          <input value={f.summary} onChange={set('summary')} placeholder="e.g. Replace breaker on PDU-B2" required />
        </label>
      )}
      <div className="field wide seg">
        {['permit', 'workorder'].map((k) => (
          <button type="button" key={k} className={f.kind === k ? 'on' : ''} disabled={!!initial} onClick={() => setF({ ...f, kind: k })}>
            {k === 'permit' ? 'Permit to work' : 'Work order (no permit)'}
          </button>
        ))}
      </div>
      <label className="field">Type of work
        <select value={f.hazard} onChange={set('hazard')}>
          {Object.entries(data.hazards).map(([id, h]) => <option key={id} value={id}>{h.label}</option>)}
        </select>
        <span className="hint">{data.hazards[f.hazard]?.hint}</span>
      </label>
      <label className="field">Zone
        <select value={f.zoneId} onChange={set('zoneId')}>
          {data.site.zones.map((z) => <option key={z.id} value={z.id}>{z.name} ({z.id})</option>)}
        </select>
      </label>
      <label className="field">Starts<input type="datetime-local" value={f.start} onChange={set('start')} required /></label>
      <label className="field">Ends<input type="datetime-local" value={f.end} onChange={set('end')} required /></label>
      {f.kind === 'permit' && (
        <label className="field wide">Procedure (Confluence page id, optional)
          <input value={f.sopPageId} onChange={set('sopPageId')} placeholder={isDemo() ? 'hot-work' : 'e.g. 65538'} />
          <span className="hint">PermitLock records the page version at approval and suspends the permit if the procedure changes.</span>
        </label>
      )}
      <div className="preview wide">
        {check?.error ? <span className="error">{check.error}</span> : verdict && (
          <>
            <div className="preview-head"><Verdict verdict={verdict} /> <span className="muted">for this zone and window, right now</span></div>
            {check.conflicts.map((c) => <ConflictCard key={c.id} c={c} now={new Date().toISOString()} />)}
          </>
        )}
      </div>
      {err && <div className="error wide">{err}</div>}
      <div className="actions wide">
        <button className="primary" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

export default function Panel({ issueKey, embedded, onChanged, onClose }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [editing, setEditing] = useState(false);
  const [ack, setAck] = useState({});
  const [busy, setBusy] = useState(false);

  const load = () => call('getIssue', { key: issueKey }).then(setData).catch((e) => setErr(e.message));
  useEffect(() => {
    load();
    const t = setInterval(load, embedded ? 20000 : 5000);
    return () => clearInterval(t);
  }, [issueKey]);

  const act = async (name, extra = {}) => {
    setBusy(true);
    setErr(null);
    try {
      setData(await call(name, { key: issueKey, ...extra }));
      setAck({});
      onChanged?.();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const a = data?.activity;
  const warns = useMemo(() => (a?.conflicts || []).filter((c) => c.severity === 'WARN'), [a]);
  if (!data) return <div className="loading">{err || 'Loading…'}</div>;

  if (!a || editing) {
    return (
      <div className="panel">
        {!embedded && <PanelHeader issueKey={issueKey} onClose={onClose} />}
        {!a && <p className="muted">Register this issue with PermitLock so it is checked against everything else on site, now and for as long as it runs.</p>}
        <WorkForm data={data} initial={a} submitLabel={a ? 'Save changes' : 'Register with PermitLock'}
          onSubmit={async (input) => { setData(await call('register', { key: issueKey, input })); setEditing(false); onChanged?.(); }}
          onCancel={a ? () => setEditing(false) : null} />
      </div>
    );
  }

  const now = data.now;
  const isPermit = a.kind === 'permit';
  const canApprove = isPermit && ['requested', 'suspended'].includes(a.status);
  const canClose = isPermit ? ['approved', 'active', 'suspended'].includes(a.status) : a.status === 'scheduled';
  const canCancel = isPermit ? a.status === 'requested' : a.status === 'scheduled';
  const lastSuspend = [...(a.audit || [])].reverse().find((x) => x.action === 'SUSPENDED');
  const wasActive = a.suspension && (a.audit || []).some((x) => x.action === 'ACTIVATED' && x.at <= a.suspension.at && x.at >= (a.approvedAt || ''));

  return (
    <div className="panel">
      {!embedded && <PanelHeader issueKey={issueKey} summary={a.summary} onClose={onClose} />}
      <div className="panel-top">
        <Status status={a.status} />
        {!['closed', 'expired', 'cancelled', 'done'].includes(a.status) && <Verdict verdict={a.verdict} />}
        <span className="muted small">{isPermit ? 'Permit to work' : 'Work order'} · checked {when(now, now)}</span>
      </div>

      {a.status === 'suspended' && (
        <div className="banner danger">
          <div className="banner-title">{wasActive ? '⛔ STOP WORK — permit pulled while work was in progress' : '⛔ Permit suspended'}</div>
          <div>{a.suspension?.reason}</div>
          <div className="small">Suspended {when(lastSuspend?.at || a.suspension?.at, now)} by PermitLock. Make the area safe; a safety authority must re-approve before work resumes.</div>
        </div>
      )}
      {a.causedSuspensionOf?.length > 0 && (
        <div className="banner warn">
          <div className="banner-title">This work pulled {a.causedSuspensionOf.length === 1 ? 'a permit' : `${a.causedSuspensionOf.length} permits`}</div>
          {a.causedSuspensionOf.map((p) => <div key={p.key}><strong>{p.key}</strong> {p.summary}</div>)}
          <div className="small">Coordinate with the permit holder before starting.</div>
        </div>
      )}
      {a.sopUnverified && a.status !== 'suspended' && <div className="banner warn">Could not confirm the procedure version. Check the SOP manually.</div>}

      <dl className="meta">
        <dt>Work</dt><dd>{a.hazardLabel}</dd>
        <dt>Zone</dt><dd>{a.zoneName} <span className="muted">({a.zoneId})</span></dd>
        <dt>Window</dt><dd>{windowText(a, now)}</dd>
        <dt>Requested by</dt><dd>{a.requestedByName}</dd>
        {isPermit && <><dt>Approved by</dt><dd>{a.approvedByName && a.status !== 'requested' ? a.approvedByName : '—'}</dd></>}
        {a.sopPageId && <><dt>Procedure</dt><dd>{a.sopPageId}{a.sopVersion != null && ` · v${a.sopVersion} at approval`}</dd></>}
      </dl>

      <h4>Conflicts {a.conflicts.length > 0 && <span className="count">{a.conflicts.length}</span>}</h4>
      {a.conflicts.length === 0 && <div className="muted">No conflicts with approved or scheduled work.</div>}
      {a.conflicts.map((c) => (
        <ConflictCard key={c.id} c={c} now={now} ack={!!ack[c.id]} onAck={canApprove ? (v) => setAck({ ...ack, [c.id]: v }) : null} />
      ))}
      {a.pending?.length > 0 && (
        <>
          <h4 className="muted">Also requested for this window</h4>
          {a.pending.map((c) => <ConflictCard key={c.id} c={c} now={now} />)}
        </>
      )}

      {err && <div className="error">{err}</div>}
      <div className="actions">
        {canApprove && (
          <button className="primary" disabled={busy || a.verdict === 'BLOCK' || warns.some((w) => !ack[w.id])}
            title={a.verdict === 'BLOCK' ? 'Resolve blocking conflicts first' : ''}
            onClick={() => act('approve', { acknowledge: Object.keys(ack).filter((k) => ack[k]) })}>
            {a.status === 'suspended' ? 'Re-approve' : 'Approve permit'}
          </button>
        )}
        {canClose && <button disabled={busy} onClick={() => act('close')}>{isPermit ? 'Close permit (work done)' : 'Mark done'}</button>}
        {canCancel && <button disabled={busy} onClick={() => act('cancel')}>Cancel</button>}
        {!['closed', 'expired', 'cancelled', 'done'].includes(a.status) && <button className="link" onClick={() => setEditing(true)}>Edit details</button>}
      </div>
      {canApprove && a.verdict === 'BLOCK' && <div className="muted small">Approval is locked while blocking conflicts exist.</div>}

      <h4>Audit trail</h4>
      <ol className="audit">
        {[...a.audit].reverse().map((x, i) => (
          <li key={i} className={`audit-${x.action}`}>
            <span className="audit-action">{x.action}</span> <span className="muted small">{when(x.at, now)} · {x.by}</span>
            {x.note && <div className="small">{x.note}</div>}
          </li>
        ))}
      </ol>
    </div>
  );
}

function PanelHeader({ issueKey, summary, onClose }) {
  return (
    <div className="panel-header">
      <div>
        <a className="issue-link" onClick={() => router.open(`/browse/${issueKey}`)}>{issueKey}</a>
        {summary && <div className="panel-summary">{summary}</div>}
      </div>
      {onClose && <button className="link" onClick={onClose}>Close ✕</button>}
    </div>
  );
}
