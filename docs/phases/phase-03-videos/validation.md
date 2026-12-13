---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-12T17:45:09-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-12T17:44:12-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-12T17:44:53-03:00"
issues:
  - id: IC-1
    status: resolved
    resolved_by: revision
    summary: "Global 10 req/min throttle collides with part signing and stream/download redirects"
  - id: AMB-1
    status: resolved
    resolved_by: revision
    summary: "'Rascunho' in Phase 03 vs the draft → publication flow of Phase 04"
  - id: AMB-2
    status: resolved
    resolved_by: revision
    summary: "10GB limit unit and accepted file types are not defined"
  - id: DG-1
    status: resolved
    resolved_by: clarification
    summary: "Phase 02 exposes no lookup of the authenticated user's channel"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

- **IC-1** — The videos controller gets its own limit of 120 requests per 60s per client (`@Throttle`); the global 10 req/60s stays for every other controller, auth included. Recorded as a `**Revisions:**` entry on TD-07 (2026-12-12).
- **AMB-1** — Phase 03's status describes the upload/processing lifecycle only (`draft → processing → ready | error`); publication is a separate attribute Phase 04 adds. Recorded as a `**Revisions:**` entry on TD-08 (2026-12-12).
- **AMB-2** — Limit of 10 GiB (10 × 1024³ bytes); any `video/*` content type is accepted when the upload starts, and ffprobe in the worker is the real check (`INVALID_MEDIA`). Recorded as a `**Revisions:**` entry on TD-02 (2026-12-12).
- **DG-1** — `ChannelsService` (owner of `Channel`) gains a lookup of the channel by user id, exported to the videos module; the videos module does not query `channels` itself. Clarification only — follows the inherited Single Responsibility convention, no TD change.

## Re-validation (2026-12-12)

Rechecked after the resolutions: the three revisions do not contradict any other TD or inherited decision (TD-02's 10 GiB matches its 64 MiB part size and 160-part ceiling; TD-08's status enum is unchanged; the throttle override is scoped to the new controller). Every decided TD with libraries has an entry in `library-refs.md` (bullmq, @nestjs/bullmq, @aws-sdk/client-s3, @aws-sdk/s3-request-presigner). Every capability in `## Capability Coverage` still maps to a decided TD.
