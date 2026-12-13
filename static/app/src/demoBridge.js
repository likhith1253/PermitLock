// Local demo stand-in for @forge/bridge. Runs the real PermitLock service in the
// browser with an in-memory store, a fake Jira and a clock you can fast-forward.
import { createService } from '../../../src/core/service.js';
import { memoryStore, fakeJira } from '../../../src/core/memory.js';

let offset = 0;
const clock = () => new Date(Date.now() + offset).toISOString();
const store = memoryStore();
const jira = fakeJira({ project: 'OPS' });
const svc = createService({ store, jira, clock });
const you = { id: 'demo:you', name: 'You (Site manager)' };

const handlers = {
  getBoard: (p) => svc.board(p?.at),
  getIssue: (p) => svc.getIssue(p.key),
  register: (p) => svc.register(p.key, p.input, you),
  approve: (p) => svc.approve(p.key, you, p.acknowledge || []),
  close: (p) => svc.close(p.key, you, p.note),
  cancel: (p) => svc.cancel(p.key, you, p.note),
  checkZone: (p) => svc.checkZone(p),
  seedDemo: () => svc.seedDemo({ withSop: true }),
  simulate: (p) => svc.simulate(p.event),
  getSettings: async () => ({ projectKey: 'OPS' }),
  saveSettings: async (p) => p,
};

export async function invoke(name, payload) {
  try {
    return await handlers[name](payload);
  } catch (e) {
    return { error: e.message, code: e.code || 'INTERNAL' };
  }
}

export const view = {
  getContext: async () => ({ moduleKey: 'permitlock-board', extension: {} }),
};

export const router = { open: () => {} };

// Extra controls only the local demo has: time travel, SOP edits, a Jira inbox.
window.__permitlockDemo = {
  advance: async (hours) => {
    offset += hours * 3600_000;
    await svc.monitor();
  },
  now: clock,
  revisePage: async (id) => {
    jira.revisePage(id);
    await svc.monitor();
  },
  jiraLog: () => jira.log.slice(-20).reverse(),
  createIssue: (summary) => jira.createIssue({ summary }),
};
