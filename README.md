# PermitLock

**Permit systems check once. PermitLock watches the whole site continuously, and pulls a permit the moment the world around it changes.**

PermitLock is an Atlassian Forge app for data centres and facilities teams that run their maintenance in Jira or Jira Service Management. It checks permits to work against everything else happening on site, and it keeps checking after approval. When new work collides with a permit that is already running, PermitLock suspends it, posts a stop-work notice on the issue and notifies the people involved.

![Site board](docs/board.jpg)

## The problem

A hot-work permit is approved at 09:00. It was safe at 09:00. At 11:00 the fire team books a sprinkler isolation in the same data hall. Nobody re-checks the welding permit, because the permit system already said yes.

Most permit processes check for simultaneous-operations (SIMOPS) conflicts once, at approval. The incidents happen in what changes afterwards.

## What it does

- **Continuous monitoring and live revocation.** Every approved or active permit is re-evaluated whenever an issue is created or changed, after every action in the app, and every five minutes. A new blocking conflict suspends the permit immediately, with a Jira comment, a `permit-suspended` label and a notification to the assignee, reporter and watchers. The issue that caused it gets a comment too.
- **Picks up other teams' tickets.** Any Jira issue labelled `zone-<id>` and `hazard-<type>` (for example `zone-dh1` and `hazard-fire-suppression-impairment`) becomes a work order as soon as it is created or edited, with its window running to the due date. The fire team doesn't need to know PermitLock exists: their ordinary ticket pulls the welder's permit.
- **Time-aware conflicts.** Every job has a window. Conflicts are found wherever windows overlap, days ahead as well as right now. A generator test booked for Thursday 16:00 pulls the chiller shutdown approved for Thursday 14:00–18:00.
- **Procedure drift.** A permit records the Confluence SOP version at approval. If the procedure is edited later, the permit is suspended until someone re-approves it against the new version.
- **Deterministic verdicts.** `CLEAR`, `WARN` or `BLOCK` come from a rule table (hazard pair × zone scope × time overlap), each rule citing a standard such as OSHA 29 CFR 1910.147, NFPA 51B or NFPA 70E. No AI decides whether work is safe.
- **Isolations outlast suspension.** Suspending an active LOTO, impairment, cooling shutdown or confined-space permit stops the work, not the hazard. The locks are still on, so energising that room stays blocked until the permit is closed.
- **Guard rails on approval.** Only administrators of the issue's Jira project can approve. Blocked permits cannot be approved. Warnings must each be acknowledged. Nobody approves their own permit. A permit whose procedure can't be read is not approved. Every transition goes into an append-only audit trail.
- **One answer everywhere.** The Jira board, the issue panel, the Rovo agent and the MCP tools all call the same service.

## Surfaces

| Where | What |
|---|---|
| **Jira → Apps → PermitLock** | Site board: zone map coloured by risk with a 72-hour time slider, schedule by zone with conflict bands, live alerts, conflicts ahead, a planning check, and demo controls. |
| **Issue panel** | Register an issue as a permit or work order, see its verdict with a live preview while you fill it in, approve, close, and read the audit trail. |
| **Rovo agent** | "PermitLock Safety" answers questions such as "Is Data Hall 1 safe for hot work this afternoon?" using read-only actions. |
| **MCP** | The same five actions are exposed through `rovo:mcp`. [`skills/permitlock/SKILL.md`](skills/permitlock/SKILL.md) tells external agents (Claude, Cursor) how to use them. |

## Try it in 60 seconds

On a Jira site with PermitLock installed:

1. Open **Apps → PermitLock** and click **Load demo data centre**. The demo only loads into an empty PermitLock or over earlier demo data; it never wipes real permits. This creates six issues in your first Jira project: an active hot-work permit, an electrical isolation, a chiller shutdown two days out, a battery permit awaiting approval and two work orders.
2. Click **Fire team impairs sprinklers in Data Hall 1**. A new work order is created. Within a second the running hot-work permit shows **STOP WORK**, Data Hall 1 turns red, and the permit's Jira issue gets the comment, label and notification.
3. Click **Generator test booked for two days ahead**. The chiller permit for that day is pulled, before anyone has started work.
4. Drag the time slider to see the site later today or later in the week.
5. Open the battery permit and approve it, or open a suspended permit and try to re-approve it (blocked while the conflict stands).

### Without a Jira site

```powershell
npm install
npm --prefix static/app install
npm run demo
```

Open http://localhost:5178. This runs the same UI and the same service in the browser, against a simulated site with a clock you can fast-forward and a procedure you can revise.

## How it works

```
Jira board ─┐
Issue panel ┼─ resolver ─┐
Rovo / MCP ─┼─ actions ──┼─► service ─► engine · lifecycle · monitor (pure, tested)
Triggers ───┘            │      ├─► Forge KVS (permits, work orders, alerts)
(issue events, 5 min)    │      └─► Jira REST (comments, labels, notify) · Confluence (SOP versions)
```

- `src/core/` holds all the logic in plain JavaScript with no Forge imports. It runs in Node, in the Forge runtime and in the browser demo.
- `src/core/catalog.js` holds the hazard types and the 15 conflict rules. `src/core/site.js` is the default site model.
- `src/core/monitor.js` is the continuous monitor: one pure pass that activates, expires and suspends permits, and catches SOP drift.
- `src/forge/` contains the KVS and Jira adapters. `src/index.js` holds the resolver, triggers and actions.
- `static/app/` is the React Custom UI.

Design notes and trade-offs are in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). The product spec is in [`docs/PRD.md`](docs/PRD.md).

## Tests

```powershell
npm test
```

30 tests cover the engine and the service end to end. They include live revocation, alerts delivered exactly once across repeated monitor runs, a future suspension driven by a booking two days ahead, SOP drift, re-approval after a conflict clears, order-independence of the monitor, approval permissions, and the demo refusing to wipe real data.

## Deploy

See [`docs/DEPLOY.md`](docs/DEPLOY.md).

## Limits

- Permits are edited from the PermitLock panel; changing a Jira field does not move them. Labelled work orders follow their labels and due date, but start when PermitLock first sees them, so they can't be booked days ahead. Editing an approved permit sends it back for approval.
- The site model (zones and adjacency) is built in. Jira Assets sync is future work.
- The conflict rules are a reasonable starting set, not a substitute for a site's own safety case.
- The board, the Rovo agent and the MCP tools show every hazard on the site, because a safety view must not hide one. Work in projects the reader can't browse shows as "Restricted work item". Issue-level actions check the user's own Jira access, and only Jira admins can load or drive the demo. Issue security levels are not checked.
- Monitor writes use read-compare-write with a revision number, not a transaction. Overlapping runs can skip a write, which the next run repairs. Alerts are de-duplicated by event id.

## License

MIT
