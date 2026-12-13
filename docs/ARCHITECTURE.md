# PermitLock — Architecture & Plan

## Shape

One deterministic core, many surfaces. Every surface (Jira board, issue panel, Rovo agent, MCP tools, triggers) calls the same service, which calls the same pure engine. No surface computes its own verdict.

```
                 ┌──────────── Forge app (nodejs22.x) ────────────┐
 Jira global page ─┐                                               │
 Jira issue panel ─┼─ Custom UI (React) ── invoke ── resolver ─┐   │
 Rovo agent ───────┤                                           │   │
 MCP clients ──────┼─ rovo:mcp ── action functions ────────────┼─► service ─► engine / monitor / lifecycle (pure)
 Issue events ─────┤                                           │      │
 5-min schedule ───┴─ trigger functions ───────────────────────┘      ├─► store  (Forge KVS)
                                                                      └─► jira   (comments, labels, notify, Confluence page versions)
 Local demo: same React app + same service, with an in-memory store, a fake Jira and a controllable clock.
```

## Code layout

```
manifest.yml                 Forge modules, scopes, functions
src/core/                    pure JS, no Forge imports, runs in Node and the browser
  catalog.js                 hazard types and conflict rules (data-centre set)
  site.js                    default site model: zones, adjacency, map layout
  engine.js                  overlap, zone relation, evaluate(), verdicts
  lifecycle.js               permit transitions + append-only audit
  monitor.js                 runMonitor(state, now): activations, expiries, suspensions, SOP drift
  service.js                 use cases over injected {store, jira, clock}
  demo.js                    demo scenario + scripted "site change" events
src/forge/                   Forge adapters
  index.js                   resolver, triggers, Rovo/MCP action handlers
  store.js                   KVS-backed store
  jira.js                    Jira/Confluence REST adapter
test/                        node:test suites for core
static/app/                  React + Vite Custom UI (board, panel), demo shim
skills/permitlock/SKILL.md   skill for external agents using the MCP tools
```

## Data

KVS keys (Jira installation):

| Key | Value |
|---|---|
| `site` | site model `{ name, zones: [{id, name, kind, rect}], adjacency: [[a,b]] }` |
| `act:<ISSUE-KEY>` | activity / permit record |
| `alerts` | last 100 alerts, newest first |

Activity record:

```js
{ key, summary, kind: 'permit' | 'workorder', hazard, zoneId, start, end,   // ISO UTC
  status,            // permit: requested|approved|active|suspended|closed|expired|cancelled
                     // workorder: scheduled|done|cancelled
  requestedBy, approvedBy, sopPageId, sopVersion, acknowledged: [conflictId],
  notified: [conflictId], suspension: { reason, at, conflicts } | null, audit: [{at, by, action, note}] }
```

Why KVS and not Jira issue properties: one query lists the whole site in a single call, and Rovo/MCP actions read the same records. Jira still gets visible signals (comments, label, notifications), so people who never open the app see a stop-work.

## Engine rules

- Overlap: `a.start < b.end && b.start < a.end`.
- Zone relation: `same`, `adjacent` (site adjacency) or `site` (anywhere). A rule fires if the relation is within the rule's scope: `ZONE ⊂ ADJACENT ⊂ SITE`.
- Counted against a target: work orders that are `scheduled`, and permits that are `approved` or `active`. Requested, suspended and finished permits are not live hazards.
- Verdict: worst severity among conflicts; `CLEAR` if none.
- Conflict id: `<otherKey>:<ruleId>`, used for acknowledgements and alert de-duplication.

## Continuous monitor

`runMonitor(activities, site, now, sopVersions)` is pure and returns updated records plus events. For each approved or active permit:

1. `now ≥ end` → `expired`.
2. Any `BLOCK` conflict → `suspended` (approval never allows a BLOCK, so any BLOCK is new). Event `SUSPENDED` with the conflicts and the keys that caused it.
3. SOP version differs from the approved version → `suspended` (`SOP_CHANGED`). Version unreadable → event `SOP_UNVERIFIED` once.
4. New `WARN` not acknowledged at approval → event `NEW_WARNING` once.
5. Approved and `now ≥ start` → `active`.

It runs after every mutation through the service, on Jira issue created/updated events, and every five minutes (scheduled trigger), so time-window changes are caught even when nobody touches Jira.

Side effects for `SUSPENDED`: comment on the permit (stop-work notice with reasons), label `permit-suspended`, Jira notify to assignee/reporter/watchers, comment on each causing issue, and an alert in the feed.

## Lifecycle rules

- `approve`: from `requested` or `suspended`. Approver ≠ requester. Verdict `BLOCK` → refused. Verdict `WARN` → requires acknowledging each warning. Records the SOP version.
- `close`: from `approved`, `active` or `suspended`. `cancel`: from `requested`.
- Every transition appends to `audit`. Nothing is ever removed from it.

## Surfaces

- **Site board** (`jira:globalPage`): zone map coloured by risk at a chosen time, time slider, 72-hour timeline by zone with conflict markers, alert feed, upcoming conflicts, demo controls.
- **Issue panel** (`jira:issuePanel`): register the issue, verdict, conflicts, approve/close, audit.
- **Rovo agent** + **`rovo:mcp`**: five read-only actions (`check-zone-safety`, `get-permit-status`, `list-site-alerts`, `list-upcoming-conflicts`, `list-site-model`). The agent prompt forbids inventing verdicts.

## Decisions & assumptions

- Plain JavaScript (ESM) with JSDoc: no build step for functions, and the core runs unchanged in the browser demo.
- Site model in app storage, not Jira Assets (Premium-only). Documented upgrade path.
- Suspended permits never auto-resume; a human re-approves.
- When a new work order collides with an approved permit, the permit is suspended and both issues are flagged. PermitLock cannot stop a work order from being created, so it protects the permit holder.
- Confluence is optional. Without it, SOP-linked permits show `SOP unverified` instead of passing silently.

## Build order

1. Core engine, lifecycle, monitor + tests.
2. Service + demo scenario + tests.
3. Forge adapters, manifest, resolver, triggers, actions.
4. React UI: board, panel; local demo shim.
5. Rovo prompt, MCP, SKILL.md, README.

## Changes after design review

A design review of this document raised eight issues. What changed in the build:

| Issue | Resolution |
|---|---|
| Edits in Jira are not seen | Schedule, zone and hazard are edited from the PermitLock panel, which is the only editor. Issue events still re-run the monitor; a resolved Jira issue ends its work order; deleted issues are removed. |
| Concurrent runs overwrite each other | Records carry `rev`; writes check it and skip if stale. Side effects are claimed with an `fx:<eventId>` key, so alerts and comments go out once. |
| Suspension depends on order | Every permit is judged against the same snapshot. A changed permit goes back to `requested`, so only new or moved work can pull an untouched permit. Tested. |
| App writes retrigger the monitor | Triggers use `ignoreSelf: true`; the monitor is idempotent either way. |
| One `alerts` key | One key per alert: `alert:<inverted time>:<id>`. |
| SOP checks are noisy | Only distinct page ids are fetched. A 404 suspends; any other error marks the permit `SOP unverified` without suspending. |
| Stale acknowledgements | Conflict ids include the other job's zone and window, so moving it raises a new warning. |
| Permits stuck after the conflict ends | Evaluation only looks at the part of the window still ahead, and work orders end automatically at their end time. The board and panel run the monitor when they load, so status never lags. |
