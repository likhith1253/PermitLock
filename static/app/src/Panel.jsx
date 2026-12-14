import React, { useEffect, useMemo, useState } from 'react';
import { router } from '@forge/bridge';
import { call, windowText, when, STATUS_LABEL, relationText, toLocalInput, fromLocalInput, isDemo, ms } from './lib.js';

const PERSISTS = ['ELECTRICAL_LOTO', 'FIRE_SUPPRESSION_IMPAIRMENT', 'COOLING_SHUTDOWN', 'CONFINED_SPACE'];

// Suggest Confluence pages as the user types a title; picking one stores its id.
function SopMatches({ text, pick }) {
  const [pages, setPages] = useState([]);
  useEffect(() => {
    if (isDemo() || /^\d+$/.test(text) || text.trim().length < 2) return setPages([]);
    const t = setTimeout(() => call('findPages', { text }).then(setPages).catch(() => setPages([])), 300);
    return () => clearTimeout(t);
  }, [text]);
  return pages.length ? (
    <span className="sop-matches">
      {pages.map((p) => <button type="button" key={p.id} className="link" onClick={() => pick(p)}>{p.title} (v{p.version})</button>)}
    </span>
  ) : null;
}

export function Verdict({ verdict, small }) {
  const text = { CLEAR: 'Clear', WARN: 'Warning', BLOCK: 'Blocked' }[verdict] || verdict;
  return <span className={`verdict v-${verdict}${small ? ' small' : ''}`}>{text}</span>;
}

export function Status({ status }) {
  return <span className={`status s-${status}`}>{STATUS_LABEL[status] || status}</span>;
}

// Shift change: the holder names the next holder with a note; that person accepts at the work face.
function Handover({ a, me, busy, act, now }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState([]);
  const [to, setTo] = useState(null);
  const [note, setNote] = useState('');
  useEffect(() => { setOpen(false); setTo(null); setQuery(''); setNote(''); }, [a.handoverTo, a.signedOnBy]);
  useEffect(() => {
    if (query.trim().length < 2) return setFound([]);
    const t = setTimeout(() => call('findUsers', { query }).then(setFound).catch(() => setFound([])), 300);
    return () => clearTimeout(t);
  }, [query]);
  if (a.handoverTo) {
    return (
      <div className="banner lock" role="status">
        <div className="banner-title">Handover to {a.handoverToName} waiting {when(a.handoverAt, now)}</div>
        <div className="small">{a.signedOnByName} stays responsible until {a.handoverToName} accepts. Note: {a.handoverNote}</div>
        {(a.handoverTo === me || isDemo()) && <button className="primary" disabled={busy} onClick={() => act('acceptHandover')}>Accept handover{isDemo() ? ` as ${a.handoverToName}` : ''}</button>}
      </div>
    );
  }
  if (!open) return <div className="muted small"><button className="link" onClick={() => setOpen(true)}>Hand over to next shift</button></div>;
  return (
    <div className="handover card-inset">
      <label>Next holder <input value={to ? to.name : query} onChange={(e) => { setTo(null); setQuery(e.target.value); }} placeholder="Type a name" /></label>
      {!to && found.length > 0 && <div className="sop-matches">{found.map((u) => <button type="button" className="link" key={u.id} onClick={() => setTo(u)}>{u.name}</button>)}</div>}
      <label>Handover note <textarea rows="2" value={note} onChange={(e) => setNote(e.target.value)} placeholder="What is done, what is still live, what to watch" /></label>
      <button className="primary" disabled={busy || !to || !note.trim()} onClick={() => act('handover', { to: to.id, toName: to.name, note })}>Offer handover</button>{' '}
      <button onClick={() => setOpen(false)}>Cancel</button>
    </div>
  );
}

// Lockout: each isolation point with its own lock, then a second person proves it dead.
function Isolation({ a, me, busy, act, now, canLock, err }) {
  const [rows, setRows] = useState(null);
  const [hint, setHint] = useState('');
  useEffect(() => { setRows(null); }, [a.locks]);
  const iso = a.isolation;
  if (a.locks === 'applied' && iso) {
    const mine = iso.appliedBy === me && !isDemo();
    return (
      <div className={`banner ${iso.verifiedAt ? 'lock' : 'danger'}`} role="status">
        <div className="banner-title">{iso.verifiedAt ? `Isolation verified by ${iso.verifiedByName}` : 'Isolation NOT verified: do not start work'}</div>
        <ul className="points">{iso.points.map((p) => <li key={p.id}><span className="lock-no">{p.lockNo}</span> {p.label}</li>)}</ul>
        <div className="small">Locks fitted by {iso.appliedByName} {when(iso.appliedAt, now)}{iso.verifiedAt ? `, proved dead ${when(iso.verifiedAt, now)}.` : '. A second person must try every point and test it dead.'} The isolation stays a hazard until the locks come off, whatever the permit window says.</div>
        {!iso.verifiedAt && (mine
          ? <div className="small"><strong>Someone else must verify this.</strong></div>
          : <button className="primary big" disabled={busy} onClick={() => act('verifyIsolation')}>Tried and tested dead: verify{isDemo() ? ' as You' : ''}</button>)}
      </div>
    );
  }
  if (!canLock) return null;
  if (!rows) {
    return (
      <div className="muted small">
        <button className="primary big" disabled={busy} onClick={async () => {
          const s = await call('suggestIsolation', { key: a.key }).catch(() => ({ points: [] }));
          setHint(s.note || '');
          setRows((s.points.length ? s.points : [{ label: '' }]).map((p) => ({ ...p, lockNo: '' })));
        }}>Record isolation points</button>
      </div>
    );
  }
  const set = (i, k, v) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <div className="isolation card-inset">
      <h4>Isolation points</h4>
      {hint && <div className="small muted">{hint}</div>}
      {rows.map((r, i) => (
        <div className="point-row" key={i}>
          <input aria-label={`Point ${i + 1}`} value={r.label} onChange={(e) => set(i, 'label', e.target.value)} placeholder="What is isolated, e.g. CB-7" />
          <input aria-label={`Lock number for point ${i + 1}`} className="lock-input" value={r.lockNo} onChange={(e) => set(i, 'lockNo', e.target.value)} placeholder="Lock no." />
          <button className="link" aria-label={`Remove point ${i + 1}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button className="link" onClick={() => setRows([...rows, { label: '', lockNo: '' }])}>+ Add point</button>
      {err && <div className="error" role="alert">{err}</div>}
      <div className="actions">
        <button className="primary big" disabled={busy || !rows.length || rows.some((r) => !r.label.trim() || !r.lockNo.trim())} onClick={() => act('applyLocks', { points: rows })}>Locks fitted</button>
        <button onClick={() => setRows(null)}>Cancel</button>
      </div>
    </div>
  );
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
          {relationText(c.relation, c)} · overlap {windowText(c.window, now)} · <span className="ref">{c.ref}</span>
          {c.pending && ' · not approved yet'}
        </div>
        {c.also?.length > 0 && <div className="muted small">Also: {c.also.map((x) => `${x.ruleId} (${x.severity.toLowerCase()}) ${x.reason}`).join('; ')}</div>}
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
      if (!isDemo() && f.sopPageId.trim() && !/^\d+$/.test(f.sopPageId.trim())) throw new Error('Pick the procedure page from the suggestions (or enter its page id).');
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
        <label className="field wide">Procedure (Confluence page, optional)
          <input value={f.sopPageId} onChange={set('sopPageId')} placeholder={isDemo() ? 'hot-work' : 'Type part of the page title, or a page id'} />
          <SopMatches text={f.sopPageId} pick={(p) => setF({ ...f, sopPageId: p.id })} />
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
  const [safe, setSafe] = useState(null);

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
  const locked = a.locks === 'applied';
  const stopPending = a.status === 'suspended' && a.suspension?.stopConfirmed === false;
  const canApprove = isPermit && (a.status === 'requested' || (a.status === 'suspended' && !stopPending));
  const inWindow = ms(a.start) <= ms(now) && ms(now) < ms(a.end);
  const canSignOn = isPermit && a.status === 'approved' && inWindow;
  const canLock = isPermit && a.status === 'active' && !locked && PERSISTS.includes(a.hazard) && (a.signedOnBy === data.me || isDemo());
  const canClose = !locked && !stopPending && (isPermit ? ['approved', 'active', 'suspended'].includes(a.status) : a.status === 'scheduled');
  const canCancel = !locked && (isPermit ? a.status === 'requested' : a.status === 'scheduled');
  const lastSuspend = [...(a.audit || [])].reverse().find((x) => x.action === 'SUSPENDED');
  const wasActive = !!a.suspension?.wasActive;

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
          <div className="small">Suspended {when(lastSuspend?.at || a.suspension?.at, now)} by PermitLock.
            {stopPending ? ' Stop the work, make the area safe, then confirm below. The shift lead is alerted until someone does.' : ' A safety authority must re-approve before work resumes.'}
            {a.suspension?.escalations > 0 && <strong> Escalated {a.suspension.escalations}×.</strong>}
          </div>
          {stopPending && <button className="primary big" disabled={busy} onClick={() => act('confirmStop')}>Stopped and made safe</button>}
        </div>
      )}
      {a.stillWorking && a.status === 'requested' && (
        <div className="banner lock">
          <div className="banner-title">Change waiting for approval, work continues</div>
          <div className="small">The crew stays signed on under the current approval. PermitLock counts the job as live from {when(a.start, now)} to {when(a.end, now)} until the change{a.wanted ? ` (new window ${windowText(a.wanted, now)})` : ''} is approved.</div>
        </div>
      )}
      {locked && !a.isolation && (
        <div className="banner lock">
          <div className="banner-title">Locks applied {when(a.locksAppliedAt, now)}</div>
          <div className="small">This isolation counts as a hazard until the locks are removed, whatever the permit window says.</div>
        </div>
      )}
      <Isolation a={{ ...a, key: issueKey }} me={data.me} busy={busy} act={act} now={now} canLock={canLock} err={err} />
      {isPermit && a.status === 'active' && !(locked && a.isolation && !a.isolation.verifiedAt) && <Handover a={a} me={data.me} busy={busy} act={act} now={now} />}
      {a.overrun && a.status === 'active' && <div className="banner warn">The permit window has passed and work is still signed on. Sign off or extend the permit.</div>}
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
        {a.equipmentId && <><dt>Equipment</dt><dd>{a.equipmentName} <span className="muted">({a.equipmentId})</span></dd></>}
        <dt>Window</dt><dd>{windowText(a, now)}</dd>
        <dt>Requested by</dt><dd>{a.requestedByName}</dd>
        {isPermit && <><dt>Approved by</dt><dd>{a.approvedByName && a.status !== 'requested' ? a.approvedByName : '—'}</dd></>}
        {isPermit && a.status === 'active' && a.signedOnByName && <><dt>Held by</dt><dd>{a.signedOnByName}</dd></>}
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

      {a.verdict === 'BLOCK' && !['closed', 'expired', 'cancelled', 'done'].includes(a.status) && (
        <div className="safe-window">
          {!safe && <button className="link" onClick={async () => setSafe(await call('nextSafeWindow', { key: issueKey }).catch((e) => ({ reason: e.message })))}>Find the next safe window</button>}
          {safe?.start && <div><strong>Earliest safe window:</strong> {windowText(safe, now)} <span className="muted small">(advisory{safe.verdict === 'WARN' ? ', has warnings' : ''})</span></div>}
          {safe?.note && <div className="small">{safe.note}</div>}
          {safe && !safe.start && <div className="muted">{safe.reason}{safe.blockedBy?.length ? `: ${safe.blockedBy.map((b) => b.otherKey).join(', ')}` : ''}</div>}
        </div>
      )}

      {err && <div className="error">{err}</div>}
      <div className="actions">
        {canSignOn && <button className="primary big" disabled={busy || a.verdict === 'BLOCK'} onClick={() => act('signOn')}>Sign on (start work)</button>}
        {isPermit && a.status === 'approved' && !inWindow && <span className="muted small">Ready. Sign on opens {when(a.start, now)}.</span>}
        {locked && (a.signedOnBy === data.me || isDemo()) && <button disabled={busy} onClick={() => act('removeLocks')}>All locks removed{isDemo() && a.signedOnByName ? ` (as ${a.signedOnByName.split(' (')[0]})` : ''}</button>}
        {canApprove && (
          <button className="primary" disabled={busy || a.verdict === 'BLOCK' || warns.some((w) => !ack[w.id])}
            title={a.verdict === 'BLOCK' ? 'Resolve blocking conflicts first' : ''}
            onClick={() => act('approve', { acknowledge: Object.keys(ack).filter((k) => ack[k]) })}>
            {a.status === 'suspended' ? 'Re-approve' : 'Approve permit'}
          </button>
        )}
        {canClose && <button disabled={busy} onClick={() => act('close')}>{isPermit ? 'Sign off (area made safe)' : 'Mark done'}</button>}
        {canCancel && <button disabled={busy} onClick={() => act('cancel')}>Cancel</button>}
        {!['closed', 'expired', 'cancelled', 'done'].includes(a.status) && <button className="link" onClick={() => setEditing(true)}>Edit details</button>}
      </div>
      {canApprove && a.verdict === 'BLOCK' && <div className="muted small">Approval is locked while blocking conflicts exist.</div>}

      <h4>Audit trail</h4>
      <ol className="audit">
        {[...a.audit].reverse().map((x, i) => (
          <li key={i} className={`audit-${x.action}`}>
            <span className="audit-action">{x.action}</span> <span className="muted small">{when(x.at, now)} · {x.by === a.requestedBy ? a.requestedByName : x.by === a.approvedBy ? a.approvedByName || x.by : x.by}</span>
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
