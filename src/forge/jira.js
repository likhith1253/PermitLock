import api, { route } from '@forge/api';

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

async function call(method, path, body) {
  const res = await api.asApp().requestJira(path, { method, headers: JSON_HEADERS, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`Jira ${method} failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.status === 204 ? null : res.json().catch(() => null);
}

// Plain text -> Atlassian Document Format, one paragraph per line.
const adf = (text) => ({
  type: 'doc',
  version: 1,
  content: text.split('\n').map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })),
});

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export function forgeJira(store) {
  const names = new Map();
  return {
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
    notify: (key, subject, text) =>
      call('POST', route`/rest/api/3/issue/${key}/notify`, {
        subject,
        textBody: text,
        htmlBody: esc(text).replace(/\n/g, '<br>'),
        to: { reporter: true, assignee: true, watchers: true },
      }),
    async createIssue({ summary, description }) {
      const config = (await store.get('config')) || {};
      let projectKey = config.projectKey;
      if (!projectKey) {
        const page = await call('GET', route`/rest/api/3/project/search?maxResults=1&orderBy=key`);
        projectKey = page?.values?.[0]?.key;
        if (!projectKey) throw new Error('No Jira project found. Create a project first.');
      }
      const project = await call('GET', route`/rest/api/3/project/${projectKey}`);
      const types = (project.issueTypes || []).filter((t) => !t.subtask);
      const type = types.find((t) => /task|service request|work/i.test(t.name)) || types[0];
      const created = await call('POST', route`/rest/api/3/issue`, {
        fields: { project: { key: projectKey }, summary, issuetype: { id: type.id }, description: adf(description || '') },
      });
      return created.key;
    },
    async getPageVersion(pageId) {
      const res = await api.asApp().requestConfluence(route`/wiki/api/v2/pages/${pageId}`, { headers: { Accept: 'application/json' } });
      if (res.status === 404) return { missing: true };
      if (!res.ok) return { error: true };
      const page = await res.json();
      return { version: page.version?.number ?? null, title: page.title };
    },
  };
}
