import * as resolverPkg from '@forge/resolver';
import { createService, ServiceError } from './core/service.js';
import { HAZARDS } from './core/catalog.js';
import { forgeStore } from './forge/store.js';
import { forgeJira } from './forge/jira.js';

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
resolver.define('getBoard', safe(({ payload, context }) => service().board(payload?.at, userOf(context))));
resolver.define('getIssue', safe(({ payload, context }) => service().getIssue(payload?.key || context.extension?.issue?.key, userOf(context))));
resolver.define('register', safe(({ payload, context }) => service().register(payload.key || context.extension?.issue?.key, payload.input, userOf(context))));
resolver.define('approve', safe(({ payload, context }) => service().approve(payload.key, userOf(context), payload.acknowledge || [])));
resolver.define('close', safe(({ payload, context }) => service().close(payload.key, userOf(context), payload.note)));
resolver.define('cancel', safe(({ payload, context }) => service().cancel(payload.key, userOf(context), payload.note)));
resolver.define('checkZone', safe(({ payload, context }) => service().checkZone(payload, userOf(context))));
resolver.define('seedDemo', safe(({ context }) => service().seedDemo({}, userOf(context))));
resolver.define('simulate', safe(({ payload, context }) => service().simulate(payload.event, userOf(context))));
export const handler = resolver.getDefinitions();

// Continuous monitoring: every issue change and every five minutes.
export async function onIssueEvent(event) {
  const key = event?.issue?.key;
  if (key && event.eventType === 'avi:jira:deleted:issue') {
    await forgeStore.del(`act:${key}`);
    await forgeStore.del(`arch:${key}`);
  } else if (key) {
    // Labelled tickets from any team join the site picture on their own.
    const fields = await forgeJira().getIssueFields(key).catch(() => null);
    if (fields) await service().ingest(key, fields).catch((e) => console.warn(`ingest ${key}: ${e.message}`));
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
const caller = (payload, context) => ({ id: context?.principal?.accountId || payload?.context?.accountId || null });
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

export async function actionSiteModel() {
  const s = await service().site();
  return asText({
    site: s.name,
    zones: s.zones.map((z) => ({ id: z.id, name: z.name, kind: z.kind })),
    adjacency: s.adjacency,
    hazards: Object.entries(HAZARDS).map(([id, h]) => ({ id, label: h.label, examples: h.hint })),
  });
}
