import { asApp, asUser, route } from '@forge/api';
import { forgeStore } from './store.js';
import { handoverFacts } from '../core/service.js';

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

async function call(method, path, body) {
  const res = await asApp().requestJira(path, { method, headers: JSON_HEADERS, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`Jira ${method} failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.status === 204 ? null : res.json().catch(() => null);
}

// Plain text -> Atlassian Document Format, one paragraph per line.
const adf = (text) => ({
  type: 'doc',
  version: 1,
  content: text.split('\n').map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })),
});

// PermitLock's own Jira fields (jira:customField module keys).
export const FIELD_KEYS = {
  zone: 'permitlock-zone', hazard: 'permitlock-hazard', equipment: 'permitlock-equipment',
  start: 'permitlock-work-start', end: 'permitlock-work-end', state: 'permitlock-state',
};

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export function forgeJira() {
  const names = new Map();
  const ids = new Map();
  let fieldIds;
  // Forge fields get a customfield_NNNNN id per site; find them by module key once per invocation.
  async function fields() {
    // The app cannot see its own fields in the field search, so ids are learned from a signed-in user (learnFields).
    if (!fieldIds) fieldIds = (await forgeStore.get('fieldIds')) || {};
    return fieldIds;
  }
  async function issueId(key) {
    if (!ids.has(key)) ids.set(key, (await call('GET', route`/rest/api/3/issue/${key}?fields=summary`)).id);
    return ids.get(key);
  }
  // App-owned fields are written through the app field API, which needs no screen configuration.
  async function setAppField(key, field, value) {
    const id = (await fields())[field];
    if (!id) throw new Error(`PermitLock field ${field} not known yet; a Jira admin needs to open the PermitLock page once`);
    await call('PUT', route`/rest/api/3/app/field/${id}/value`, { updates: [{ issueIds: [Number(await issueId(key))], value }] });
  }
  async function transitionWhere(key, test) {
    const { transitions = [] } = await call('GET', route`/rest/api/3/issue/${key}/transitions`);
    const t = transitions.find(test);
    if (t) await call('POST', route`/rest/api/3/issue/${key}/transitions`, { transition: { id: t.id } });
    return !!t;
  }
  return {
    /** Zone, hazard, equipment and window as Jira holds them (the source of truth). */
    async readWork(key) {
      const f = await fields();
      const list = ['summary', 'labels', 'duedate', f.zone, f.hazard, f.equipment, f.start, f.end].filter(Boolean).join(',');
      const issue = await call('GET', route`/rest/api/3/issue/${key}?fields=${list}`);
      const v = issue?.fields || {};
      return { summary: v.summary, labels: v.labels || [], duedate: v.duedate || null, zoneId: v[f.zone] || null, hazard: v[f.hazard] || null,
        equipmentId: v[f.equipment] || null, start: v[f.start] || null, end: v[f.end] || null };
    },
    async writeWork(key, rec) {
      await setAppField(key, 'zone', rec.zoneId);
      await setAppField(key, 'hazard', rec.hazard);
      await setAppField(key, 'equipment', rec.equipmentId || null);
      await setAppField(key, 'start', rec.start);
      await setAppField(key, 'end', rec.end);
    },
    /** Mirror PermitLock's state onto the issue: state field, plus the Flagged marker while suspended. */
    async syncState(key, state, rec = {}) {
      // Issue property: readable without screen config, indexed for JQL (issue.property[permitlock].state).
      await call('PUT', route`/rest/api/3/issue/${key}/properties/permitlock`, handoverFacts(rec, state));
      await setAppField(key, 'state', state);
      const f = await fields();
      if (f.flagged) await call('PUT', route`/rest/api/3/issue/${key}`, { fields: { [f.flagged]: state === 'SUSPENDED' ? [{ value: 'Impediment' }] : null } });
    },
    /** Move to the first "in progress" status the workflow offers. */
    startWork: (key) => transitionWhere(key, (t) => t.to?.statusCategory?.key === 'indeterminate'),
    /** Move to a hold status if the workflow has one; the flag and state field carry it otherwise. */
    /** Send the issue back to a to-do status. */
    /** Resolve the issue (first transition into a done status). */
    finishWork: (key) => transitionWhere(key, (t) => t.to?.statusCategory?.key === 'done'),
    unstartWork: (key) => transitionWhere(key, (t) => t.to?.statusCategory?.key === 'new'),
    holdWork: (key) => transitionWhere(key, (t) => /suspend|block|hold|stop/i.test(t.to?.name || t.name)),
    async statusCategory(statusId) {
      return (await call('GET', route`/rest/api/3/status/${statusId}`))?.statusCategory?.key || null;
    },
    // Runs as the signed-in user: Jira itself decides what they can see.
    async canAccess(key, user, action) {
      const res = await asUser().requestJira(route`/rest/api/3/issue/${key}?fields=project`, { headers: { Accept: 'application/json' } });
      if (!res.ok) return false;
      if (action !== 'approve') return true;
      const projectKey = (await res.json()).fields.project.key;
      const perm = await asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=ADMINISTER_PROJECTS`, { headers: { Accept: 'application/json' } });
      return perm.ok && !!(await perm.json()).permissions?.ADMINISTER_PROJECTS?.havePermission;
    },
    // Checked per project, one call each.
    // shortcut: ignores issue-level security schemes; switch to a JQL search as the user if a site uses them.
    async visibleKeys(keys) {
      const projects = [...new Set(keys.map((k) => k.split('-')[0]))];
      const ok = new Set();
      for (const p of projects) {
        const res = await asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${p}&permissions=BROWSE_PROJECTS`, { headers: { Accept: 'application/json' } }).catch(() => null);
        if (res?.ok && (await res.json()).permissions?.BROWSE_PROJECTS?.havePermission) ok.add(p);
      }
      return keys.filter((k) => ok.has(k.split('-')[0]));
    },
    async isAdmin() {
      const res = await asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, { headers: { Accept: 'application/json' } }).catch(() => null);
      return !!res?.ok && !!(await res.json()).permissions?.ADMINISTER?.havePermission;
    },
    async findUsers(query) {
      const res = await asUser().requestJira(route`/rest/api/3/user/search?query=${query}&maxResults=10`, { headers: { Accept: 'application/json' } });
      if (!res.ok) return [];
      return (await res.json()).filter((u) => u.accountType === 'atlassian' && u.active).map((u) => ({ id: u.accountId, name: u.displayName }));
    },
    async getIssueFields(key) {
      const issue = await call('GET', route`/rest/api/3/issue/${key}?fields=summary,labels,duedate`);
      return issue?.fields || null;
    },
    async getIssueSummary(key) {
      const issue = await call('GET', route`/rest/api/3/issue/${key}?fields=summary`);
      return issue?.fields?.summary || null;
    },
    async getUserName(accountId) {
      if (accountId.startsWith('demo:')) return null;
      if (!names.has(accountId)) {
        const u = await call('GET', route`/rest/api/3/user?accountId=${accountId}`);
        names.set(accountId, u?.displayName || accountId);
      }
      return names.get(accountId);
    },
    comment: (key, text) => call('POST', route`/rest/api/3/issue/${key}/comment`, { body: adf(text) }),
    addLabel: (key, label) => call('PUT', route`/rest/api/3/issue/${key}`, { update: { labels: [{ add: label }] } }),
    notify: (key, subject, text, accountIds = []) =>
      call('POST', route`/rest/api/3/issue/${key}/notify`, {
        subject,
        textBody: text,
        htmlBody: esc(text).replace(/\n/g, '<br>'),
        to: { reporter: true, assignee: true, watchers: true, users: accountIds.map((accountId) => ({ accountId })) },
      }).catch((e) => {
        // Nobody to tell (e.g. app-created issue, no shift lead set) is not a failed delivery.
        if (!/No recipients/i.test(e.message)) throw e;
      }),
    async createIssue({ summary, description }) {
      const page = await call('GET', route`/rest/api/3/project/search?maxResults=1&orderBy=key`);
      const projectKey = page?.values?.[0]?.key;
      if (!projectKey) throw new Error('No Jira project found. Create a project first.');
      const project = await call('GET', route`/rest/api/3/project/${projectKey}`);
      const types = (project.issueTypes || []).filter((t) => !t.subtask);
      const type = types.find((t) => /task|service request|work/i.test(t.name)) || types[0];
      const created = await call('POST', route`/rest/api/3/issue`, {
        fields: { project: { key: projectKey }, summary, issuetype: { id: type.id }, description: adf(description || '') },
      });
      return created.key;
    },
    async getPageVersion(pageId) {
      const res = await asApp().requestConfluence(route`/wiki/api/v2/pages/${pageId}`, { headers: { Accept: 'application/json' } });
      if (res.status === 404) return { missing: true };
      if (!res.ok) return { error: true };
      const page = await res.json();
      return { version: page.version?.number ?? null, title: page.title };
    },
    // shortcut: filters page titles client-side from the 250 newest pages (no search scope needed);
    // switch to CQL search (search:confluence) once sites have more procedures than that.
    async findPages(text) {
      const res = await asUser().requestConfluence(route`/wiki/api/v2/pages?limit=250&sort=-modified-date`, { headers: { Accept: 'application/json' } });
      if (!res.ok) return [];
      const q = text.toLowerCase();
      return ((await res.json()).results || []).filter((p) => p.title.toLowerCase().includes(q)).slice(0, 8).map((p) => ({ id: p.id, title: p.title, version: p.version?.number ?? null }));
    },
  };
}

/** Find PermitLock's field ids by looking as the signed-in user, and remember them for triggers. */
export async function learnFields() {
  if (await forgeStore.get('fieldIds')) return;
  const all = [];
  // Jira caps the page size (50 today), so step by what actually came back.
  for (let at = 0; ; ) {
    const res = await asUser().requestJira(route`/rest/api/3/field/search?type=custom&maxResults=50&startAt=${at}`, { headers: JSON_HEADERS });
    if (!res.ok) return;
    const page = await res.json();
    const got = page.values || [];
    all.push(...got);
    at += got.length;
    if (page.isLast !== false || !got.length) break;
  }
  const ids = {};
  for (const [k, mk] of Object.entries(FIELD_KEYS)) {
    const f = all.find((x) => String(x.schema?.custom || '').endsWith(`/${mk}`));
    if (f) ids[k] = f.id;
  }
  ids.flagged = all.find((x) => x.name === 'Flagged')?.id;
  if (!Object.keys(FIELD_KEYS).every((k) => ids[k])) return false;
  await forgeStore.set('fieldIds', ids);
  return true;
}

/** For Confluence: every issue PermitLock has a state on, newest first. Read from Jira, the source of truth. */
export async function sitePermits() {
  const jql = 'issue.property[permitlock].state is not EMPTY AND statusCategory != Done ORDER BY updated DESC';
  // As the reader, so a Confluence page never shows issues they can't open in Jira.
  const res = await asUser().requestJira(route`/rest/api/3/search/jql?jql=${jql}&maxResults=50&fields=summary,status&properties=permitlock`, { headers: JSON_HEADERS });
  if (!res.ok) throw new Error(`Jira search failed: ${res.status}`);
  const body = await res.json();
  return (body.issues || []).map((i) => {
    const p = i.properties?.permitlock || {};
    return { ...p, key: i.key, summary: i.fields.summary, zoneId: p.zone, status: i.fields.status?.name };
  });
}
