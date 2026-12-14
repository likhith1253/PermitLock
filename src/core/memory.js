// In-memory store and fake Jira/Confluence for tests and the local demo.

export function memoryStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  const clone = (v) => (v === undefined ? undefined : structuredClone(v));
  return {
    get: async (k) => clone(data.get(k)),
    set: async (k, v) => void data.set(k, clone(v)),
    del: async (k) => void data.delete(k),
    list: async (prefix) => [...data.keys()].filter((k) => k.startsWith(prefix)).sort().map((k) => ({ key: k, value: clone(data.get(k)) })),
    dump: () => Object.fromEntries(data),
  };
}

export function fakeJira({ project = 'OPS', pages = { 'hot-work': 3 }, approvers = null, hidden = [] } = {}) {
  let seq = 100;
  const issues = new Map();
  const pageVersions = new Map(Object.entries(pages));
  const log = [];
  const issue = (key) => {
    if (!issues.has(key)) issues.set(key, { key, summary: key, comments: [], labels: [], notifications: [] });
    return issues.get(key);
  };
  return {
    issues,
    log,
    // approvers: null lets anyone approve; otherwise only listed user ids.
    async canAccess(key, user, action) {
      if (hidden.includes(key)) return false;
      return action !== 'approve' || !approvers || approvers.includes(user.id);
    },
    async readWork(key) {
      return { labels: [], ...(issue(key).work || {}), summary: issue(key).summary };
    },
    async writeWork(key, rec) {
      issue(key).work = { zoneId: rec.zoneId, hazard: rec.hazard, equipmentId: rec.equipmentId || null, start: rec.start, end: rec.end };
    },
    async syncState(key, state) {
      issue(key).state = state;
      issue(key).flagged = state === 'SUSPENDED';
    },
    async startWork(key) {
      issue(key).status = 'In Progress';
    },
    async finishWork(key) {
      issue(key).status = 'Done';
      return true;
    },
    async unstartWork(key) {
      issue(key).status = 'To Do';
    },
    async holdWork(key) {
      issue(key).status = 'On hold';
    },
    async visibleKeys(keys) {
      return keys.filter((k) => !hidden.includes(k));
    },
    async findUsers(query) {
      return [{ id: 'demo:jared', name: 'Jared Dunn' }, { id: 'demo:richard', name: 'Richard Hendricks' }, { id: 'demo:gilfoyle', name: 'Bertram Gilfoyle' }].filter((u) => u.name.toLowerCase().includes(String(query).toLowerCase()));
    },
    async isAdmin(user) {
      return !approvers || approvers.includes(user.id);
    },
    async createIssue({ summary }) {
      const key = `${project}-${++seq}`;
      issues.set(key, { key, summary, comments: [], labels: [], notifications: [] });
      return key;
    },
    async getIssueSummary(key) {
      return issues.get(key)?.summary || null;
    },
    async getUserName(id) {
      return id;
    },
    async comment(key, text) {
      issue(key).comments.push(text);
      log.push({ type: 'comment', key, text });
    },
    async addLabel(key, label) {
      const i = issue(key);
      if (!i.labels.includes(label)) i.labels.push(label);
    },
    async notify(key, subject, text) {
      issue(key).notifications.push({ subject, text });
      log.push({ type: 'notify', key, subject });
    },
    async getPageVersion(id) {
      return pageVersions.has(id) ? { version: pageVersions.get(id) } : { missing: true };
    },
    revisePage(id) {
      pageVersions.set(id, (pageVersions.get(id) || 0) + 1);
    },
  };
}
