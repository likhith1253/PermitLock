// Local demo stand-in for @forge/bridge. Runs the real PermitLock service in the
// browser with an in-memory store, a fake Jira and a clock you can fast-forward.
import { createService, handoverFacts } from '../../../src/core/service.js';
import { memoryStore, fakeJira } from '../../../src/core/memory.js';

let offset = 0;
const clock = () => new Date(Date.now() + offset).toISOString();
const store = memoryStore();
const jira = fakeJira({ project: 'OPS' });
const svc = createService({ store, jira, clock });
const you = { id: 'demo:you', name: 'You (Site manager)' };
const holder = async (key) => { const r = await svc.read(key); return r?.signedOnBy ? { id: r.signedOnBy, name: r.signedOnByName } : you; };

const handlers = {
  getBoard: (p) => svc.board(p?.at),
  getIssue: (p) => svc.getIssue(p.key),
  register: (p) => svc.register(p.key, p.input, you),
  approve: (p) => svc.approve(p.key, you, p.acknowledge || []),
  close: (p) => svc.close(p.key, you, p.note),
  cancel: (p) => svc.cancel(p.key, you, p.note),
  signOn: (p) => svc.signOn(p.key, you),
  // The demo user stands in for the holder: only the holder fits or removes locks.
  applyLocks: async (p) => svc.applyLocks(p.key, await holder(p.key), p.points),
  verifyIsolation: (p) => svc.verifyIsolation(p.key, you, p.note),
  suggestIsolation: (p) => svc.suggestIsolation(p.key, you),
  removeLocks: async (p) => svc.removeLocks(p.key, await holder(p.key), p.note),
  // The demo plays the people on site: the current holder offers, the named person accepts.
  handover: async (p) => { const r = await svc.read(p.key); return svc.handover(p.key, { id: r.signedOnBy, name: r.signedOnByName }, p); },
  acceptHandover: async (p) => { const r = await svc.read(p.key); return svc.acceptHandover(p.key, { id: r.handoverTo, name: r.handoverToName }); },
  dismissSyncError: () => svc.dismissSyncError(you).then(() => ({ ok: true })),
  sitePermits: async () => ({ rows: (await svc.activities()).map((a) => ({ ...handoverFacts(a, svc.stateOf(a)), key: a.key, summary: a.summary, zoneId: a.zoneId })), timezone: (await svc.settings()).timezone }),
  confirmStop: (p) => svc.confirmStop(p.key, you, p.note),
  nextSafeWindow: (p) => svc.nextSafeWindow(p),
  checkZone: (p) => svc.checkZone(p),
  adminView: async () => ({ ...(await svc.adminView(you)), signals: { url: null, hasSecret: false } }),
  rotateSignalSecret: async () => ({ url: null, hasSecret: true, secret: 'demo-secret' }),
  findUsers: (p) => svc.findUsers(p.query, you),
  saveSettings: (p) => svc.saveSettings(p, you),
  saveRules: (p) => svc.saveRules(p, you),
  seedDemo: () => svc.seedDemo({ withSop: true }),
  simulate: (p) => svc.simulate(p.event),
};

export async function invoke(name, payload) {
  try {
    return await handlers[name](payload);
  } catch (e) {
    return { error: e.message, code: e.code || 'INTERNAL' };
  }
}

export const view = {
  getContext: async () => ({ moduleKey: location.hash === '#admin' ? 'permitlock-admin' : location.hash === '#status' ? 'permitlock-status' : 'permitlock-board', extension: {} }),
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
