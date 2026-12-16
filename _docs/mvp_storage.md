# Rogo MVP — Storage Model

**Document ID**: Rogo-REQ-STORAGE-001
**Version**: 0.3
**Date**: March 13, 2026

---

## Principle

Everything that feeds into agent work (prompts, design docs, requirements, plans, review criteria) is **configuration-as-code** and lives in Git. Everything else (sessions, metrics, audit, operational data) lives in external storage.

---

## Two Storage Categories

### Git Storage — "Source code for AI agents"
Content that agents read to do their work. Versioned, auditable, co-located with the code it governs.

- Design documents
- Requirements & assessments
- Plans & phase plans
- Review criteria & findings
- Agent prompts & templates
- Any artifact used to generate or review code

**Locations**:
- CR-scoped artifacts: `_docs/change-requests/CR-<number>-<slug>/` within the repository worktree
- Prompt templates: `_docs/prompts/<activity_type>.md` (one file per activity type). The `Activity.prompt_template_path` column points here. Adding a new activity role is a new file + a seed row, no code change.

### Data Storage — "Operational data"
Structured data produced during execution. Not needed by agents to do their work.

- Agent sessions (tokens, cost, duration)
- Verification results
- Metrics & performance data
- Audit logs & event trail
- Notifications

**Location**: PostgreSQL tables (via Prisma ORM), JSONB fields on existing entities.

### Event/Stream Storage — "Real-time operational data"
Transient event data for real-time communication and replay.

- Activity status changes
- Agent log output (real-time streaming to UI)
- Workflow state transitions
- Notification events

**Location**: Redis Streams. Chosen over pub/sub because:
- **Persistence** — messages survive restarts
- **Consumer groups** — built-in, no extra work
- **Replay** — can re-read past events (debugging, UI reconnection)
- **Ordered** — guaranteed ordering with stream IDs

Events are also archived to PostgreSQL `event_log` for long-term queryability.

---

## MVP v1 Approach

For MVP v1 there is **no storage abstraction layer**. Agents access git content directly via the worktree filesystem, and operational data via standard DB queries/Prisma.

```
MVP v1 — Direct Access
 ├── Git artifacts   → read/write files in worktree (_docs/change-requests/CR-<n>-<slug>/)
 ├── Operational data → PostgreSQL via Prisma
 ├── Event streams   → Redis Streams (real-time activity updates, agent logs)
 └── Real-time UI    → Socket.io backed by Redis Streams (CR room subscriptions)
```

This is intentionally simple. The three storage categories are cleanly separated, so an abstraction layer can be introduced later without changing the underlying storage or the data model.

---

## File Artifact as Registry

The **File Artifact** entity acts as an index/registry that tracks what was produced and where it lives. This registry is in the database regardless of where the artifact content is stored.

| Field | Purpose |
|-------|---------|
| artifact_type | What it is (design_doc, plan, assessment, review_findings, ...) |
| scope_level | Where it belongs (cr, phase, activity, project, repo) |
| scope_id | The ID of the scoped entity |
| storage_type | Where it's stored (`git` or `data`) |
| git_path | Path in repo (for git storage) |
| git_sha | Commit SHA (for git storage) |
| metadata | Additional structured data (JSONB) |

For MVP v1, most artifacts will be `storage_type: git`. The registry gives us queryability across CRs without needing to scan git repos.

---

## Future: Storage Abstraction Layer

Post-MVP, a storage abstraction layer can unify access so agents don't need to know where data lives:

```
Storage (abstract)
 ├── Git Storage — design docs, plans, requirements, prompts, assessments
 │                 (lives in repo: _docs/change-requests/CR-<n>-<slug>/)
 ├── Data Storage — sessions, metrics, audit, operational data
 │                  (DB tables, JSONB, etc.)
 └── Blob Storage — large files, screenshots, binaries (future)
```

An agent asks for "the design doc for CR-123" — the storage layer resolves it via the File Artifact registry and returns the content from the correct backend.

**Why this doesn't require redesign**: The File Artifact registry already tracks `storage_type` and location metadata. The abstraction layer wraps existing direct access behind an interface — callers get a cleaner API, but the underlying storage doesn't change.

---

## Redis Streams — Event Architecture

For MVP v1, Redis Streams handles all real-time communication:

| Stream | Content | Consumers |
|--------|---------|-----------|
| `cr:{id}:events` | Activity status changes, workflow transitions | Socket.io adapter → UI |
| `cr:{id}:logs` | Agent output, structured log entries | Socket.io adapter → UI, log archiver → PostgreSQL |
| `notifications` | User-facing notifications | Notification service → UI |

**Socket.io** is the transport layer between Redis Streams and the UI:
- User joins a CR room → subscribes to that CR's streams
- Automatic reconnection and fallback (WebSocket → polling)
- Room-based — only receive events for CRs you're viewing

**Archival**: A background consumer archives stream events to PostgreSQL `event_log` for long-term storage and querying. Redis Streams are trimmed after archival (configurable retention).

---

## Discussion Points

- **Blob storage**: Do we need a fourth storage type for large files (screenshots, binaries)? Not for MVP v1.
- **Cross-CR queries**: The File Artifact registry in the DB handles this — no need to scan git repos.
- **Cache layer**: Frequently-accessed git artifacts could be cached in Redis. Not for MVP v1.
- **Stream retention**: How long to keep events in Redis before trimming? TBD — start with 24h, archive everything to PostgreSQL.
