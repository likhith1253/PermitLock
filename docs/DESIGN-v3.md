# PermitLock v3 design

Goal: make PermitLock a control inside Jira, not a database next to it, and make its safety model match how permits work on a real site. Every item below is checked against what Forge offers today (Dec 2026). Preview modules are marked.

## Principles that do not change

- The engine stays deterministic. No AI decides whether work is safe.
- One service behind every surface: board, panel, Jira workflow, Rovo, MCP, web trigger.
- KVS remains the engine's working copy. Jira fields mirror it so people can see, search and automate on it.
- Every new behaviour gets a test in the in-memory suite before it ships.

## Layer 1: Jira is where you see and enforce it

| Piece | Forge module | Design |
|---|---|---|
| Fields | `jira:customField` | **Zone** (string), **Hazard** (string), **Work start** / **Work end** (datetime), **PermitLock state** (string, written only by the app: CLEAR, WARN, BLOCK, SUSPENDED, LOCKED-OUT). Searchable in JQL. Editing Zone/Hazard/Work window on any issue registers or updates it as a work order (replaces the label hack; labels stay as a fallback). |
| Suspension visible everywhere | REST | On suspension: set **Flagged** (impediment) so the card goes red on every board, set state field, and transition the issue to a status named "Suspended" or "Blocked" if the workflow has one. If not, the flag and field still carry it. |
| Enforce the verdict | `jira:workflowValidator` (Preview) | A validator admins add to "Start work"/"In progress": fails with the conflict reason when the permit is BLOCK, SUSPENDED or not approved. Works for company- and team-managed projects via `projectTypes`. |
| Glance | `jira:issueContext` | Lozenge in the issue sidebar: Clear / Warning / Blocked / Suspended / Locks applied. Expands to the summary. |
| Query | `jira:jqlFunction` | `issue in permitConflicts("KAN-8")`, `issue in suspendedBy("KAN-14")`, `issue in liveHazards("DH1")`. |

## Layer 2: the safety model a permit holder recognises

- **Explicit sign-on and sign-off.** Approval makes a permit *ready*. It becomes *active* only when the holder signs on inside its window. Steps: Sign on, Locks applied, Locks removed, Sign off (area safe). Expiry applies only to permits nobody signed on to; a signed-on permit past its end raises an OVERRUN alert instead of silently expiring.
- **Isolations persist until locks are removed.** `isLiveHazard` for LOTO, impairment, cooling shutdown and confined space is true from *locks applied* to *locks removed*, whatever the permit status. Replaces the `wasActive` approximation.
- **Stop-work loop.** A suspension of a signed-on permit needs the holder to confirm "Stopped and made safe". If nobody confirms within the site's escalation time (default 15 min), PermitLock comments, notifies the shift lead (a site setting) and raises a critical alert. Repeats until confirmed.
- **Equipment and dependencies.** The site model gains equipment (PDU-A3, BW-4, CH-2, DH1-PA2…) inside zones and directed edges: `feeds` (electrical), `cools` (cooling), `protects` (fire). Work can target a zone or a piece of equipment. Rules get a new scope, `DEPENDENT`, evaluated over the graph: energising BW-4 conflicts with a LOTO on PDU-A3 because BW-4 feeds it, wherever they sit. Assets has no Forge API today, so the graph lives in the site model; an Assets import can fill it later.
- **Next safe window.** For a BLOCK, search forward in 30-minute steps (up to 14 days) for the first window of the same length that is CLEAR. Shown in the panel, the planner and returned by Rovo.
- **Site rules with versions.** `jira:adminPage`: edit rules, escalation time, shift lead, timezone, shift times. Every save is a new version with author and diff in the audit log. A rule change runs the monitor and can suspend permits ("rule R05 changed in v4").

## Layer 3: each Atlassian product does a job its users already rely on

- **Confluence SOP picker:** search pages by title instead of typing an id.
- **Confluence macro** (`macro`): live permit status on a method statement page.
- **Shift handover page:** at each shift change (site setting, e.g. 07:00 and 19:00 local) PermitLock creates a Confluence page: active, suspended and why, locks still applied, conflicts in the next 12 hours. Needs `write:page:confluence`.
- **Building signals** (`webtrigger`, authenticated by a site secret in a header): a fire panel or BMS posts `{zone|equipment, hazard, start, end, source}`; PermitLock creates a work order issue and re-evaluates. Static response format so it qualifies for Runs on Atlassian.
- **JSM portal:** only if the site has Jira Service Management. Contractors request permits through a request type, and the verdict shows on the portal request. Built last in this layer because it needs JSM on the site.

## Layer 4: an agent that does work

- Native Forge agents cannot be assigned work items, so the agent works through actions instead:
  - `review-permit` (GET): full pre-check with conflicts, standards, next safe window, dependency path.
  - `draft-permit-request` (CREATE): creates a *requested* permit issue with the fields filled. A human approves.
  - `propose-window` (UPDATE): moves a requested permit to the next safe window. Approved permits cannot be moved by the agent.
- The prompt keeps the rule: the agent never approves, suspends or decides safety.
- `rovo:skill` (Preview) wrapping the conflict check for other agents, if its page confirms it fits.

## Layer 5: engineering depth

- **KVS transactions** for record writes and the `fx:` claim, removing both race shortcuts (verify the API first; fall back to rev-checked writes if not available).
- **Queue** (`consumer` + `@forge/events`): issue events enqueue the affected keys; the consumer re-evaluates only permits that share a zone or dependency with them. The 5-minute full pass stays as the safety net.
- **Delivery retries** with backoff for failed comments and notifications.
- **Site timezone** used for every display and for demo times.
- **Permit pack:** one exportable page per permit with approvals, acknowledgements, sign-on, locks, suspensions, SOP version.
- **Live tests:** a script that drives the deployed app on the dev site (create labelled issue, check suspension) and reports.

## Layer 6: role-based UI

- **Approval queue** (new): what waits for me, sorted by start time and risk, with the verdict and next safe window inline.
- **Shift lead board:** monochrome floor plan, colour only for problems, text labels next to colour, keyboard focus everywhere, slider drives conflicts list.
- **Permit holder panel:** big Sign on / Stop confirmed / Sign off actions, usable on a phone.
- **Admin page:** rules, site model, settings.
- Atlaskit tokens throughout; drop stat tiles, pulsing dot, emoji.

## Order of build

1. Layer 2 model changes (sign-on, locks, dependency graph, next safe window): they change the engine every other layer reads.
2. Layer 1 Jira fields, flag/transition, validator, issue context, JQL functions.
3. Layer 4 agent actions.
4. Layer 3 Confluence, web trigger, then JSM if present.
5. Layer 5, then Layer 6, then admin page.

## Out of scope

AI safety decisions, analytics and KPI pages, more rules for count, IoT hardware, native mobile, multi-site, in-app chat, Teamwork Graph until its connector API is confirmed to give Rovo useful data.

## Changes after design review

| # | Finding | Decision |
|---|---|---|
| 1 | Applied locks stop counting once the window passes, on close, on reschedule | `locks: 'applied'|'removed'|null` is its own field. While applied the hazard is open-ended (its end is treated as infinite in `overlaps`). Close, cancel, expire and archive are refused while locks are applied. Reschedule keeps lock state. |
| 2 | Alerts lost on crash; `fx:` claimed before delivery; escalation can't repeat | Outbox: each event is written as `out:<id>` with the state change, delivered from the outbox and deleted only on success, retried with backoff on the next pass. Escalations carry a repeat count in their id. The monitor also walks suspended records for the stop-work loop. Built in step 1. |
| 3 | "Ready" undefined as a hazard; two separate start actions | `approved` (shown as Ready) counts as a hazard, as today. Sign-on re-runs `evaluate` and refuses on BLOCK. Sign-on is the start: it transitions the issue to In Progress when possible, and the validator checks `signedOn`. |
| 4 | Fields and KVS both acting as truth; loop risk | Jira fields are the only truth for zone, hazard, equipment and window. KVS keeps derived state (status, locks, audit). App changes write the field and call `register` in the same call. `onIssueEvent` re-registers only when the changelog touches those fields. The `auto` guard goes. |
| 5 | Targeted queue re-evaluation misses SITE rules | Dropped. Every pass stays a full single-snapshot pass. |
| 6 | Dependency rules underspecified | Each DEPENDENT rule names its edge type (`feeds`, `cools`, `protects`) and uses the transitive closure downstream. Every piece of equipment has a `zoneId`, so zone rules apply to equipment work too. |
| 7 | Build order used settings before they existed | Step 1 now includes settings and site model in KVS (seeded from defaults), the rule set passed into `evaluate`, and the outbox. The admin UI stays later. |
| 8 | Building signals duplicate and never end | Upsert keyed on `source + target + hazard`. A `cleared` message ends it; a missing end means open until cleared. The trigger calls `register` directly. |
| 9 | Next safe window too expensive and untrustworthy | Computed on request for one permit. Candidate starts are only the end times of blocking conflicts. Labelled advisory. Requested permits are included as soft conflicts. |
| 10 | JQL functions duplicate fields | Keep only `permitConflicts(key)`. |
