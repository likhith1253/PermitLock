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
      status: 'approved',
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

export function activate(permit, now) {
  return withAudit(permit, { at: now, by: 'PermitLock', action: 'ACTIVATED', note: 'Permit window opened' }, { status: 'active' });
}

export function expire(permit, now) {
  return withAudit(permit, { at: now, by: 'PermitLock', action: 'EXPIRED', note: 'Permit window closed' }, { status: 'expired' });
}

export function suspend(permit, now, reason, conflicts = []) {
  return withAudit(
    permit,
    { at: now, by: 'PermitLock', action: 'SUSPENDED', note: reason },
    { status: 'suspended', suspension: { reason, at: now, conflicts, wasActive: permit.status === 'active' } },
  );
}

export function close(record, ctx) {
  const allowed = record.kind === 'permit' ? ['approved', 'active', 'suspended'] : ['scheduled'];
  if (!allowed.includes(record.status)) {
    throw new LifecycleError('BAD_STATE', `Cannot close something that is ${record.status}.`);
  }
  return withAudit(
    record,
    { at: ctx.now, by: ctx.byName || ctx.by, action: 'CLOSED', note: ctx.note || 'Work complete' },
    { status: record.kind === 'permit' ? 'closed' : 'done' },
  );
}

export function cancel(record, ctx) {
  const allowed = record.kind === 'permit' ? ['requested'] : ['scheduled'];
  if (!allowed.includes(record.status)) {
    throw new LifecycleError('BAD_STATE', `Cannot cancel something that is ${record.status}.`);
  }
  return withAudit(record, { at: ctx.now, by: ctx.byName || ctx.by, action: 'CANCELLED', note: ctx.note || '' }, { status: 'cancelled' });
}
