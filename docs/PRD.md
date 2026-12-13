# PermitLock — Product Requirements

> Permit systems check once. PermitLock watches the whole site continuously, and pulls a permit the moment the world around it changes.

## 1. Problem

Data centres and large facilities run many maintenance jobs at once: electrical work on PDUs and switchgear, hot work near fire-suppression systems, generator tests, chiller and CRAH maintenance, battery and UPS work. Dangerous jobs need a **permit to work**, approved by a safety authority before the job starts.

Most permit processes, paper or software, check for conflicts **once**, when the permit is approved. After that the permit is a static document. But the site keeps changing:

- Two hours into a hot-work job, another team opens a work order that impairs the fire-suppression system in the same hall.
- A generator test gets scheduled for Thursday afternoon, overlapping a cooling-plant shutdown that was approved last week.
- The procedure a permit relies on is revised after the permit was signed.

Each job was safe when it was approved. The incident comes from the change nobody re-checked. Simultaneous operations (SIMOPS) are a known cause of incidents, and the gap is not approval, it is **what happens after approval**.

## 2. Product

PermitLock is an Atlassian-native (Forge) app for Jira / Jira Service Management. Work orders and permits are Jira issues. Zones and equipment are a site model. Procedures are Confluence pages.

PermitLock does three things that a one-time approval cannot:

1. **Continuous monitoring and live revocation.** Every change on the site (a new work order, a rescheduled job, a revised SOP, the clock ticking into a new time window) re-evaluates every approved and active permit. If a permit now conflicts, PermitLock suspends it, records why, comments on the issue and notifies the holder and approver with a stop-work alert.
2. **Time-aware conflict detection.** Every permit and activity has a time window. Conflicts are found where windows overlap, including the future: a permit requested for Thursday 14:00–18:00 is flagged against a job scheduled Thursday 16:00.
3. **Data-centre and facilities focus.** The hazard catalogue and conflict rules are written for data-centre work: electrical LOTO on PDUs/UPS, hot work near fire suppression, generator vs cooling work, battery rooms, energisation.

What is **not** the innovation: permit approval forms, or having a SIMOPS matrix. Both exist. The innovation is that verdicts stay live after approval.

## 3. Users

| User | Needs |
|---|---|
| **Facilities / critical-environment engineer** (requests permits) | Know before starting whether the window is clear; get told immediately if it stops being clear. |
| **Safety authority / shift lead** (approves) | See every conflict with a reason and a rule reference; approve only when safe; never approve their own permit. |
| **Site / operations manager** | One view of the whole site now and over the next days: what is running, where conflicts are, which permits were pulled and why. |
| **Planner** | Schedule work without colliding with approved permits. |
| **AI agents** (Rovo, external MCP clients) | Ask "is zone X safe for Y between A and B?" and get the same answer the UI gives. |

## 4. Core concepts

- **Zone**: an area of the site (Data Hall 1, Electrical Room A, Generator Yard...). Zones have neighbours (adjacency).
- **Activity**: any scheduled job in a zone with a hazard type and a time window. Every Jira issue registered with PermitLock is an activity.
- **Permit**: an activity that needs authorisation. Lifecycle: `requested → approved → active → closed`, with `suspended` and `expired` as side states.
- **Conflict rule**: a pair of hazard types, a scope (same zone or adjacent) and a severity (`BLOCK` or `WARN`), with a plain reason and a standard reference (e.g. OSHA 29 CFR 1910.147, NFPA 51B, NFPA 70E).
- **Verdict**: `CLEAR`, `WARN` or `BLOCK` for an activity, with the list of conflicts.

## 5. Requirements

### Must
- R1 Register any Jira issue as a permit or activity: hazard type, zone, start, end, optional SOP (Confluence page).
- R2 Deterministic conflict engine: time-window overlap + zone scope + hazard rule table. No AI in verdicts. Unit-tested.
- R3 Approval rules: a `BLOCK` cannot be approved; a `WARN` needs an explicit acknowledgement; the approver cannot be the requester.
- R4 Continuous monitor: re-evaluates on every issue create/update and on a 5-minute schedule. Suspends approved/active permits that gain a `BLOCK` conflict; activates approved permits when their window opens; expires them when it closes.
- R5 SOP drift: a permit records the SOP version at approval. If the page changes, the permit is suspended until re-approved. If the version cannot be read, the permit is flagged `SOP unverified` (never silently treated as fine).
- R6 Stop-work alert: on suspension, add a Jira comment, add the `permit-suspended` label and notify assignee, reporter and watchers.
- R7 Audit log per permit: every transition with who, when and why. Append-only.
- R8 Site board: zone map coloured by risk at a chosen time, a timeline of all activities by zone with conflicts highlighted, and a live alert feed.
- R9 Issue panel: verdict, conflicts with reasons, lifecycle actions, audit log.
- R10 Rovo agent and MCP tools backed by the same service functions as the UI.
- R11 One-click demo seeding with a realistic data-centre scenario.

### Should
- R12 Look-ahead: the board shows conflicts coming up in the next 48 hours.
- R13 Configurable site model (zones, adjacency) stored in app storage.

### Won't (now)
- Jira Assets / CMDB sync, IoT/BMS telemetry, badge scanning, mobile app, custom Jira workflows. Documented as future work.

## 6. Key user journey (the demo)

1. Scotty requests a hot-work permit in Data Hall 1, today 10:00–16:00. Verdict: CLEAR. Picard (shift lead) approves it. At 10:00 it becomes active.
2. At 12:00 the fire team opens a work order: "Isolate pre-action sprinkler zone DH1 for valve replacement, 12:30–15:00".
3. PermitLock re-evaluates: hot work + fire-suppression impairment, same zone, overlapping windows → BLOCK. Scotty's active permit is **suspended**, the zone turns red on the map, a stop-work comment lands on the permit and Scotty and Picard are notified.
4. Meanwhile a planner schedules generator load-bank testing for Thursday 16:00. PermitLock flags it against the chiller shutdown approved for Thursday 14:00–18:00, three days ahead.
5. The site manager asks Rovo: "Is it safe to do electrical work on PDU-A3 this afternoon?" Rovo answers from the engine, with reasons and issue keys.

## 7. Success criteria

- Every conflict in the demo scenario is detected by the engine with a correct reason; covered by unit tests.
- A permit that becomes unsafe after approval is suspended without any human action, within one evaluation cycle.
- UI, Rovo and MCP give identical verdicts for the same input.
- A judge can seed the demo and see live revocation within 60 seconds.

## 8. Assumptions

- Sites track work in Jira or JSM issues; PermitLock stores its structured data in Forge storage keyed by issue, and writes visible signals (comments, labels, notifications) back to Jira.
- The site model is configured in the app rather than in Jira Assets, because Assets needs JSM Premium and is not available on every site.
- Time is handled in UTC internally; the UI shows local time.
- Conflict rules are a sensible starting set grounded in public standards; each site would tune them. They are not legal safety advice.
