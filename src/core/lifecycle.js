// Permit state transitions. Each returns a new record; the audit log only grows.

export class LifecycleError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const withAudit = (permit, entry, changes) => ({
  ...permit,
  ...changes,
  audit: [...(permit.audit || []), entry],
});

/**
 * @param permit  permit record
 * @param ctx     { by, byName, now, evaluation, acknowledge: [conflictId], sopVersion }
 */
export function approve(permit, ctx) {
  if (permit.kind !== 'permit') throw new LifecycleError('NOT_PERMIT', 'Only permits can be approved.');
  if (!['requested', 'suspended'].includes(permit.status)) {
    throw new LifecycleError('BAD_STATE', `Cannot approve a permit that is ${permit.status}.`);
  }
  if (permit.suspension?.stopConfirmed === false) {
    throw new LifecycleError('STOP_UNCONFIRMED', 'Someone must confirm the area is stopped and made safe before re-approval.');
  }
  if (ctx.by === permit.requestedBy) {
    throw new LifecycleError('SELF_APPROVAL', 'The requester cannot approve their own permit.');
  }
  const { verdict, conflicts } = ctx.evaluation;
  if (verdict === 'BLOCK') {
    throw new LifecycleError('BLOCKED', 'Blocking conflicts must be resolved before approval.');
  }
  const warnings = conflicts.filter((c) => c.severity === 'WARN').map((c) => c.id);
  const ack = ctx.acknowledge || [];
  const missing = warnings.filter((id) => !ack.includes(id));
  if (missing.length) {
    throw new LifecycleError('UNACKNOWLEDGED', `Acknowledge every warning before approving (${missing.length} left).`);
  }
  return withAudit(
    permit,
    { at: ctx.now, by: ctx.byName || ctx.by, action: 'APPROVED', note: warnings.length ? `${warnings.length} warning(s) acknowledged` : 'Clear' },
    {
      // An approved change to work already under way resumes it; anything else waits for sign-on.
      status: permit.stillWorking ? 'active' : 'approved',
      stillWorking: false,
      ...(permit.wanted || {}),
      wanted: null,
      approvedBy: ctx.by,
      approvedByName: ctx.byName || ctx.by,
      approvedAt: ctx.now,
      acknowledged: warnings,
      notified: warnings,
      sopVersion: ctx.sopVersion ?? null,
      suspension: null,
    },
  );
}

/** The holder signs on at the work face. Only a ready permit, inside its window, with no BLOCK now. */
export function signOn(permit, ctx) {
  if (permit.status !== 'approved') throw new LifecycleError('BAD_STATE', `Cannot sign on to a permit that is ${permit.status}.`);
  const t = new Date(ctx.now).getTime();
  if (t < new Date(permit.start).getTime() || t >= new Date(permit.end).getTime()) {
    throw new LifecycleError('OUTSIDE_WINDOW', 'Sign on only inside the permit window.');
  }
  if (ctx.evaluation.verdict === 'BLOCK') throw new LifecycleError('BLOCKED', 'Site conditions changed: there is a blocking conflict right now.');
  return withAudit(permit, { at: ctx.now, by: ctx.byName || ctx.by, action: 'SIGNED_ON', note: 'Work started' },
    { status: 'active', signedOnBy: ctx.by, signedOnByName: ctx.byName || ctx.by, signedOnAt: ctx.now });
}

/** Shift change: the holder names who takes over and what state the job is in. */
export function offerHandover(permit, ctx) {
  if (permit.status !== 'active') throw new LifecycleError('BAD_STATE', 'Only a signed-on permit can be handed over.');
  if (ctx.by !== permit.signedOnBy) throw new LifecycleError('NOT_HOLDER', `Only the current holder (${permit.signedOnByName}) can hand this permit over.`);
  if (!ctx.to || ctx.to === ctx.by) throw new LifecycleError('INVALID', 'Pick who takes over.');
  if (ctx.to === permit.approvedBy) throw new LifecycleError('SELF_APPROVAL', 'The person who approved this permit cannot hold it.');
  if (permit.locks === 'applied' && permit.isolation && !permit.isolation.verifiedAt) throw new LifecycleError('UNVERIFIED', 'Get the isolation verified before handing over. Nobody should inherit locks no one has proved.');
  const note = String(ctx.note || '').trim();
  if (!note) throw new LifecycleError('INVALID', 'Add a handover note: what is done, what is live, what to watch.');
  return withAudit(permit, { at: ctx.now, by: ctx.byName || ctx.by, action: 'HANDOVER_OFFERED', note: `To ${ctx.toName || ctx.to}: ${note.slice(0, 500)}` },
    { handoverTo: ctx.to, handoverToName: ctx.toName || ctx.to, handoverNote: note.slice(0, 500), handoverAt: ctx.now });
}

/** The incoming holder accepts at the work face; until then the outgoing holder stays responsible. */
export function acceptHandover(permit, ctx) {
  if (!permit.handoverTo || permit.status !== 'active') throw new LifecycleError('BAD_STATE', 'No handover is waiting on this permit.');
  if (ctx.by !== permit.handoverTo) throw new LifecycleError('NOT_HOLDER', `This handover is for ${permit.handoverToName}.`);
  return withAudit(permit, { at: ctx.now, by: ctx.byName || ctx.by, action: 'HANDED_OVER', note: `Took over from ${permit.signedOnByName}` },
    { signedOnBy: ctx.by, signedOnByName: ctx.byName || ctx.by, handoverTo: null, handoverToName: null, handoverNote: null });
}

export function applyLocks(permit, ctx) {
  if (permit.status !== 'active') throw new LifecycleError('BAD_STATE', 'Sign on before applying locks or isolations.');
  if (permit.locks === 'applied') throw new LifecycleError('BAD_STATE', 'Locks are already recorded as applied.');
  if (ctx.by !== permit.signedOnBy) throw new LifecycleError('NOT_HOLDER', `Only the holder (${permit.signedOnByName}) applies the locks.`);
  const points = (ctx.points || []).map((p, i) => ({
    id: String(i + 1), label: String(p.label || '').trim().slice(0, 120), equipmentId: p.equipmentId || null, lockNo: String(p.lockNo || '').trim().slice(0, 30),
  }));
  if (!points.length) throw new LifecycleError('INVALID', 'List at least one isolation point.');
  const bad = points.find((p) => !p.label || !p.lockNo);
  if (bad) throw new LifecycleError('INVALID', `Isolation point ${bad.id} needs a description and a lock number.`);
  const nos = points.map((p) => p.lockNo.toUpperCase());
  const dup = nos.find((n, i) => nos.indexOf(n) !== i);
  if (dup) throw new LifecycleError('INVALID', `Lock ${dup} is listed twice. Every point needs its own lock.`);
  const list = points.map((p) => `${p.label} (lock ${p.lockNo})`).join('; ');
  return withAudit(permit, { at: ctx.now, by: ctx.byName || ctx.by, action: 'LOCKS_APPLIED', note: list.slice(0, 500) }, {
    locks: 'applied', locksAppliedAt: ctx.now,
    isolation: { points, appliedBy: ctx.by, appliedByName: ctx.byName || ctx.by, appliedAt: ctx.now, verifiedBy: null, verifiedByName: null, verifiedAt: null },
  });
}

/** A second person proves the isolation: tried, tested dead, zero energy. */
export function verifyIsolation(permit, ctx) {
  if (permit.locks !== 'applied' || !permit.isolation) throw new LifecycleError('BAD_STATE', 'No isolation is recorded on this permit.');
  if (permit.isolation.verifiedAt) throw new LifecycleError('BAD_STATE', `Already verified by ${permit.isolation.verifiedByName}.`);
  if (ctx.by === permit.isolation.appliedBy) throw new LifecycleError('SELF_VERIFY', 'A second person must verify the isolation, not the one who fitted the locks.');
  return withAudit(permit, { at: ctx.now, by: ctx.byName || ctx.by, action: 'ISOLATION_VERIFIED', note: ctx.note || 'Tried and tested dead at every point' },
    { isolation: { ...permit.isolation, verifiedBy: ctx.by, verifiedByName: ctx.byName || ctx.by, verifiedAt: ctx.now } });
}

export function removeLocks(permit, ctx) {
  if (permit.locks !== 'applied') throw new LifecycleError('BAD_STATE', 'No locks are recorded on this permit.');
  if (permit.signedOnBy && ctx.by !== permit.signedOnBy) throw new LifecycleError('NOT_HOLDER', `Only the holder (${permit.signedOnByName}) removes the locks.`);
  const nos = (permit.isolation?.points || []).map((p) => p.lockNo).join(', ');
  return withAudit(permit, { at: ctx.now, by: ctx.byName || ctx.by, action: 'LOCKS_REMOVED', note: [nos && `Locks ${nos} removed`, ctx.note].filter(Boolean).join('. ') },
    { locks: 'removed', locksRemovedAt: ctx.now });
}

/** After a STOP WORK, the holder confirms the area is stopped and made safe. */
export function confirmStop(permit, ctx) {
  if (permit.status !== 'suspended' || permit.suspension?.stopConfirmed !== false) {
    throw new LifecycleError('BAD_STATE', 'There is no stop-work order waiting for confirmation.');
  }
  return withAudit(permit, { at: ctx.now, by: ctx.byName || ctx.by, action: 'STOP_CONFIRMED', note: ctx.note || 'Stopped and made safe' },
    { suspension: { ...permit.suspension, stopConfirmed: true, stopConfirmedBy: ctx.byName || ctx.by, stopConfirmedAt: ctx.now } });
}

const locked = (r, what) => {
  if (r.locks === 'applied') throw new LifecycleError('LOCKS_APPLIED', `Remove and record the locks before ${what}.`);
};

export function expire(permit, now) {
  return withAudit(permit, { at: now, by: 'PermitLock', action: 'EXPIRED', note: 'Permit window closed' }, { status: 'expired' });
}

export function suspend(permit, now, reason, conflicts = []) {
  return withAudit(
    permit,
    { at: now, by: 'PermitLock', action: 'SUSPENDED', note: reason },
    // Only work that was actually under way needs someone to confirm it stopped.
    { status: 'suspended', suspension: { reason, at: now, conflicts, wasActive: permit.status === 'active', stopConfirmed: permit.status === 'active' ? false : null, escalations: 0 },
      // A pull voids any handover offered before it.
      handoverTo: null, handoverToName: null, handoverNote: null },
  );
}

export function close(record, ctx) {
  locked(record, 'signing off');
  if (record.status === 'suspended' && record.suspension?.stopConfirmed === false) {
    throw new LifecycleError('STOP_UNCONFIRMED', 'Confirm the stop-work order first.');
  }
  const allowed = record.kind === 'permit' ? ['approved', 'active', 'suspended'] : ['scheduled'];
  if (!allowed.includes(record.status)) {
    throw new LifecycleError('BAD_STATE', `Cannot close something that is ${record.status}.`);
  }
  return withAudit(
    record,
    { at: ctx.now, by: ctx.byName || ctx.by, action: record.kind === 'permit' ? 'SIGNED_OFF' : 'CLOSED', note: ctx.note || (record.kind === 'permit' ? 'Area made safe' : 'Work complete') },
    { status: record.kind === 'permit' ? 'closed' : 'done' },
  );
}

export function cancel(record, ctx) {
  locked(record, 'cancelling');
  const allowed = record.kind === 'permit' ? ['requested'] : ['scheduled'];
  if (!allowed.includes(record.status)) {
    throw new LifecycleError('BAD_STATE', `Cannot cancel something that is ${record.status}.`);
  }
  return withAudit(record, { at: ctx.now, by: ctx.byName || ctx.by, action: 'CANCELLED', note: ctx.note || '' }, { status: 'cancelled' });
}
