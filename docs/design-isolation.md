# Isolation points and phone use

## Problem
Lockout is one flag today: "locks applied" plus a free-text note typed into a browser prompt. Real LOTO lists every isolation point (which breaker or valve, which lock number), and a second person proves it dead before work goes on. The people who stop work or check locks are on the floor with phones.

## Isolation points
- A point is `{ id, label, equipmentId, lockNo }`. The permit stores `isolation: { points, appliedBy, appliedAt, verifiedBy, verifiedAt }`. `locks: 'applied'` stays, so the engine, monitor and map keep working unchanged.
- **Suggestions** come from the site model: for a permit on equipment E, suggest E itself plus every equipment that `feeds` E directly (BW-4 feeds PDU-A3, so "Isolate BW-4 tap-off to PDU-A3"). The holder can add free points. Suggestions only, never auto-applied.
- **Apply** (holder, signed on): at least one point, each needs a lock number; duplicate lock numbers are refused.
- **Verify** (anyone except the person who applied): "tested dead / zero energy". Recorded once for the whole set.
- **Gate**: a handover and a stop-confirm still work, but sign-off already requires locks removed. New: the board's Needs you shows "Isolation not verified", the sheet and issue property carry `isolationUnverified`, and the Jira comment on apply lists the points.
- **Remove**: removes all points at once (one action, audited with the lock numbers). Per-point removal is out of scope.
- Engine: a point on other equipment (e.g. BW-4) also counts as locked equipment, so energising BW-4 is blocked by R05/R16 even when the permit's own equipment is PDU-A3.

## Phones
- Check which of our modules Forge renders in the Jira mobile app (issue panel, issue context, global page). Whatever renders must work at 375 px: stacked layout, 44 px tap targets, no hover-only information, no `window.prompt`.
- Stop-work already reaches phones through Jira's own push (comment + mention). Keep it that way; no separate app.

## Out of scope
Per-point removal, photos of locks, reading drawings.
