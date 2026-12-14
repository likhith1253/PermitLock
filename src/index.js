import { timingSafeEqual, randomBytes } from 'node:crypto';
import { webTrigger } from '@forge/api';
import * as resolverPkg from '@forge/resolver';
import { createService, ServiceError } from './core/service.js';
import { HAZARDS } from './core/catalog.js';
import { forgeStore } from './forge/store.js';
import { learnFields, forgeJira, sitePermits } from './forge/jira.js';

const service = () => createService({ store: forgeStore, jira: forgeJira() });
const userOf = (context) => ({ id: context.accountId });

// Resolver errors become { error } so the UI can show the real reason.
const safe = (fn) => async (req) => {
  try {
    return await fn(req);
  } catch (e) {
    if (e instanceof ServiceError) return { error: e.message, code: e.code };
    console.error(e);
    return { error: 'Something went wrong. Check the app logs.', code: 'INTERNAL' };
  }
};

// @forge/resolver is CommonJS; its class lands on .default or .default.default depending on the bundler.
const Resolver = resolverPkg.default?.default || resolverPkg.default;
const resolver = new Resolver();
resolver.define('getBoard', safe(async ({ payload, context }) => {
  await learnFields().catch((e) => console.warn(`learn fields: ${e.message}`));
  // Once field ids are known, write the state field on records that predate it.
  if ((await forgeStore.get('fieldIds')) && !(await forgeStore.get('statesSynced4'))) {
    await service().resyncStates();
    await forgeStore.set('statesSynced4', true);
  }
  return service().board(payload?.at, userOf(context));
}));
resolver.define('getIssue', safe(async ({ payload, context }) => (await learnFields().catch(() => {}), service().getIssue(payload?.key || context.extension?.issue?.key, userOf(context)))));
resolver.define('register', safe(({ payload, context }) => service().register(payload.key || context.extension?.issue?.key, payload.input, userOf(context))));
resolver.define('approve', safe(({ payload, context }) => service().approve(payload.key, userOf(context), payload.acknowledge || [])));
resolver.define('close', safe(({ payload, context }) => service().close(payload.key, userOf(context), payload.note)));
resolver.define('cancel', safe(({ payload, context }) => service().cancel(payload.key, userOf(context), payload.note)));
resolver.define('signOn', safe(({ payload, context }) => service().signOn(payload.key, userOf(context))));
resolver.define('applyLocks', safe(({ payload, context }) => service().applyLocks(payload.key, userOf(context), payload.points)));
resolver.define('verifyIsolation', safe(({ payload, context }) => service().verifyIsolation(payload.key, userOf(context), payload.note)));
resolver.define('suggestIsolation', safe(({ payload, context }) => service().suggestIsolation(payload.key, userOf(context))));
resolver.define('removeLocks', safe(({ payload, context }) => service().removeLocks(payload.key, userOf(context), payload.note)));
resolver.define('handover', safe(({ payload, context }) => service().handover(payload.key, userOf(context), payload)));
resolver.define('acceptHandover', safe(({ payload, context }) => service().acceptHandover(payload.key, userOf(context))));
resolver.define('confirmStop', safe(({ payload, context }) => service().confirmStop(payload.key, userOf(context), payload.note)));
resolver.define('nextSafeWindow', safe(({ payload, context }) => service().nextSafeWindow(payload, userOf(context))));
resolver.define('checkZone', safe(({ payload, context }) => service().checkZone(payload, userOf(context))));
resolver.define('dismissSyncError', safe(async ({ context }) => { await service().dismissSyncError(userOf(context)); return { ok: true }; }));
resolver.define('adminView', safe(async ({ context }) => ({ ...(await service().adminView(userOf(context))), signals: await signalInfo() })));
resolver.define('rotateSignalSecret', safe(async ({ context }) => {
  await service().adminView(userOf(context)); // admin check
  const secret = randomBytes(24).toString('hex');
  await forgeStore.set('signalSecret', secret);
  return { ...(await signalInfo()), secret };
}));
resolver.define('findUsers', safe(({ payload, context }) => service().findUsers(payload.query, userOf(context))));
resolver.define('saveSettings', safe(({ payload, context }) => service().saveSettings(payload, userOf(context))));
resolver.define('saveRules', safe(({ payload, context }) => service().saveRules(payload, userOf(context))));
resolver.define('findPages', safe(({ payload }) => (String(payload.text || '').trim().length < 2 ? [] : forgeJira().findPages(payload.text.trim()))));
resolver.define('sitePermits', safe(async () => ({ rows: await sitePermits(), timezone: (await service().settings()).timezone })));
resolver.define('seedDemo', safe(({ context }) => service().seedDemo({}, userOf(context))));
resolver.define('simulate', safe(({ payload, context }) => service().simulate(payload.event, userOf(context))));
export const handler = resolver.getDefinitions();

// Continuous monitoring: every issue change and every five minutes.
export async function onIssueEvent(event) {
  const key = event?.issue?.key;
  if (key && event.eventType === 'avi:jira:deleted:issue') {
    await forgeStore.del(`act:${key}`);
    await forgeStore.del(`arch:${key}`);
  } else if (key && event?.issue?.fields?.status?.statusCategory?.key !== 'done') {
    // Any open issue with PermitLock fields (or zone-/hazard- labels) joins the site picture on its own.
    // A resolved ticket is finished work, not new work, so it is never imported.
    const work = await forgeJira().readWork(key).catch(async (e) => { console.warn(`read ${key}: ${e.message}`); await service().syncFailed(key, e); });
    if (work) await service().ingest(key, work).catch(async (e) => { console.warn(`ingest ${key}: ${e.message}`); await service().syncFailed(key, e); });
  }
  // Jira only runs the workflow validator if an admin adds it, so the trigger enforces sign-on as well.
  if (key && event?.issue?.fields?.status?.statusCategory?.key === 'indeterminate') {
    await service().guardStart(key).catch(async (e) => { console.warn(`guard ${key}: ${e.message}`); await service().syncFailed(key, e); });
  }
  if (key && event.eventType !== 'avi:jira:deleted:issue' && event?.issue?.fields?.status?.statusCategory?.key === 'done') {
    const rec = await forgeStore.get(`act:${key}`);
    if (rec?.kind === 'workorder' && rec.status === 'scheduled') {
      await service().close(key, { id: 'jira', name: 'Jira (issue resolved)', system: true }, 'Issue resolved in Jira').catch((e) => console.warn(e.message));
    }
  }
  await service().monitor();
}

export async function onSchedule() {
  const events = await service().monitor();
  if (events.length) console.log(`PermitLock monitor: ${events.length} event(s)`);
}

// Rovo agent / MCP actions. All read-only, all answer as the calling user: issues they can't
// open in Jira show as "Restricted work item". No caller id means nothing is shown by name.
const caller = (payload, context) => ({ id: context?.accountId || context?.principal?.accountId || payload?.context?.accountId || null });
const asText = (obj) => JSON.stringify(obj, null, 1);
const pick = (c) => ({ issue: c.otherKey, summary: c.otherSummary, severity: c.severity, relation: c.relation, reason: c.reason, standard: c.ref, overlap: c.window });

export async function actionCheckZone(payload, context) {
  try {
    const r = await service().checkZone({ zoneId: String(payload.zone || '').toUpperCase(), hazard: String(payload.hazard || '').toUpperCase(), start: payload.start, end: payload.end }, caller(payload, context));
    return asText({ verdict: r.verdict, zone: r.zone, hazard: r.hazardLabel, window: { start: r.start, end: r.end }, conflicts: r.conflicts.map(pick), otherWorkInZone: r.otherWorkInZone });
  } catch (e) {
    return asText({ error: e.message, hint: 'Use list-site-model to see valid zone ids and hazard types.' });
  }
}

export async function actionPermitStatus(payload, context) {
  const key = String(payload.issueKey || '').toUpperCase();
  const r = await service().getIssue(key, caller(payload, context)).catch((e) => ({ error: e.message }));
  if (r.error) return asText({ error: r.error });
  const { registered, activity: a } = r;
  if (!registered) return asText({ error: `${key} is not registered with PermitLock.` });
  return asText({
    key: a.key, summary: a.summary, kind: a.kind, status: a.status, hazard: a.hazardLabel, zone: a.zoneName, window: { start: a.start, end: a.end },
    verdict: a.verdict, conflicts: a.conflicts.map(pick), suspension: a.suspension && { reason: a.suspension.reason, at: a.suspension.at },
    requestedBy: a.requestedByName, approvedBy: a.approvedByName || null, causedSuspensionOf: a.causedSuspensionOf,
  });
}

export async function actionListAlerts(payload, context) {
  const limit = Math.min(Number(payload.limit) || 10, 30);
  const svc = service();
  const alerts = await svc.redact(await svc.alerts(limit), caller(payload, context));
  return asText(alerts.map((a) => ({ at: a.at, type: a.type, severity: a.severity, issue: a.key, summary: a.summary, message: a.message, causedBy: a.causedBy || [] })));
}

export async function actionUpcomingConflicts(payload, context) {
  const hours = Math.min(Number(payload.hours) || 72, 24 * 14);
  const b = await service().board(undefined, caller(payload, context));
  const limit = Date.parse(b.now) + hours * 3600_000;
  return asText(b.upcoming.filter((c) => Date.parse(c.window.start) < limit).map((c) => ({ issue: c.key, summary: c.summary, ...pick(c) })));
}

export async function actionSafeWindow(payload, context) {
  try {
    const key = payload.issueKey ? String(payload.issueKey).toUpperCase() : null;
    const start = payload.from || new Date().toISOString();
    const hours = Math.min(Math.max(Number(payload.durationHours) || 4, 0.5), 72);
    const r = await service().nextSafeWindow(
      key ? { key } : { hazard: String(payload.hazard || '').toUpperCase(), zoneId: String(payload.zone || '').toUpperCase(), equipmentId: payload.equipment ? String(payload.equipment).toUpperCase() : null, start, end: new Date(Date.parse(start) + hours * 3600_000).toISOString() },
      caller(payload, context),
    );
    return asText({ advisory: 'Suggestion only; the permit is checked again at approval and sign-on.', ...r, warnings: (r.warnings || []).map(pick) });
  } catch (e) {
    return asText({ error: e.message, hint: 'Give issueKey, or zone + hazard (see list-site-model).' });
  }
}

// Files a permit REQUEST on an existing issue as the caller. It cannot approve: a person must.
export async function actionRequestPermit(payload, context) {
  const user = caller(payload, context);
  if (!user.id) return asText({ error: 'No signed-in user; PermitLock will not file a request anonymously.' });
  try {
    const key = String(payload.issueKey || '').toUpperCase();
    const r = await service().register(key, {
      kind: 'permit', hazard: String(payload.hazard || '').toUpperCase(), zoneId: String(payload.zone || '').toUpperCase(),
      equipmentId: payload.equipment ? String(payload.equipment).toUpperCase() : null, start: payload.start, end: payload.end,
    }, user);
    const a = r.activity;
    return asText({ filed: true, key: a.key, status: a.status, verdict: a.verdict, conflicts: a.conflicts.map(pick), next: 'A safety authority must approve it in the PermitLock panel on the issue.' });
  } catch (e) {
    return asText({ error: e.message });
  }
}

export async function actionSiteModel() {
  const s = await service().site();
  return asText({
    site: s.name,
    zones: s.zones.map((z) => ({ id: z.id, name: z.name, kind: z.kind })),
    adjacency: s.adjacency,
    equipment: (s.equipment || []).map((e) => ({ id: e.id, name: e.name, zone: e.zoneId })),
    connections: (s.edges || []).map((e) => `${e.from} ${e.type} ${e.to}`),
    hazards: Object.entries(HAZARDS).map(([id, h]) => ({ id, label: h.label, examples: h.hint })),
  });
}

// Workflow validator: Jira refuses to start work on a permit nobody signed on to, and refuses to
// finish one while locks are still applied. Issues PermitLock doesn't track pass through.
export async function validateTransition(args) {
  try {
    const key = args?.issue?.key;
    const rec = key && (await service().read(key));
    if (!rec || rec.kind !== 'permit') return { result: true };
    const to = await forgeJira().statusCategory(args.transition?.to?.id);
    if (to === 'indeterminate' && rec.status !== 'active') {
      const why = rec.status === 'suspended' ? `it is suspended: ${rec.suspension?.reason || ''}` : `it is ${rec.status}. Sign on in the PermitLock panel first`;
      return { result: false, errorMessage: `PermitLock: work cannot start on ${key} because ${why}` };
    }
    if (to === 'done' && rec.locks === 'applied') {
      return { result: false, errorMessage: `PermitLock: locks are still applied on ${key}. Remove them and sign off in the PermitLock panel.` };
    }
    return { result: true };
  } catch (e) {
    console.error(e);
    // Fail closed for permits: a validator that can't check must not wave work through.
    return { result: false, errorMessage: 'PermitLock could not check this permit right now. Try again.' };
  }
}

// JQL: issue in permitConflicts("KAN-8") -> every live job that conflicts with KAN-8.
export async function jqlPermitConflicts(args) {
  const key = String(args?.clause?.arguments?.[0] || '').toUpperCase();
  const view = key ? await service().getIssue(key).catch(() => null) : null;
  const keys = [...new Set((view?.activity?.conflicts || []).map((c) => c.otherKey))];
  const not = args?.clause?.operator === 'not in';
  if (!keys.length) return { jql: not ? 'id > 0' : 'id < 0' };
  return { jql: `key ${not ? 'not in' : 'in'} (${keys.join(',')})` };
}

// Issue sidebar lozenge.
const LOZENGE = { ACTIVE: 'inprogress', READY: 'new', REQUESTED: 'default', SUSPENDED: 'removed', 'LOCKS APPLIED': 'moved', SCHEDULED: 'default', 'SIGNED OFF': 'success', DONE: 'success' };
export async function issueContextStatus(payload) {
  const key = payload?.extension?.issue?.key;
  const rec = key && (await service().read(key).catch(() => null));
  if (!rec) return { status: { type: 'lozenge', value: { label: 'Not tracked', type: 'default' } } };
  const svc = service();
  const state = svc.stateOf(rec);
  const label = rec.status === 'suspended' ? 'Suspended' : state.charAt(0) + state.slice(1).toLowerCase();
  return { status: { type: 'lozenge', value: { label, type: LOZENGE[state] || 'default' } } };
}

async function signalInfo() {
  return { url: await webTrigger.getUrl('permitlock-signal').catch(() => null), hasSecret: !!(await forgeStore.get('signalSecret')) };
}

// Building / fire-panel signals. Unauthenticated by design (machines call it), so every call
// must carry the admin-issued secret in x-permitlock-secret. The response is static (Runs on
// Atlassian), so rejected calls are recorded where admins see them: the board's sync banner.
export async function onSignal(request) {
  const expected = await forgeStore.get('signalSecret');
  const given = String(request?.headers?.['x-permitlock-secret']?.[0] || '');
  const a = Buffer.from(given);
  const b = Buffer.from(String(expected || ''));
  const ACCEPTED = { outputKey: 'accepted' }; // static response: Forge needs to know which output to send
  const fail = async (msg) => (await service().syncFailed('building signal', new Error(msg)), ACCEPTED);
  if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) return fail('rejected: missing or wrong x-permitlock-secret header');
  let body;
  try {
    body = JSON.parse(request.body || '{}');
  } catch {
    return fail('rejected: body is not JSON');
  }
  try {
    await service().signal(body);
  } catch (e) {
    return fail(`rejected: ${e.message}`);
  }
  return ACCEPTED;
}
