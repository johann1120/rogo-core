# Crosscutting concepts

Three concerns run through every domain under `apps/api/src/` rather than living in one: where a
fact is stored and who writes it, how a failure is logged so it can be explained later, and who
may reach what. This page explains how each one is built and why, and names the `_rogo` document
that holds its rules; the long documents linked from each section hold the detail.

## Data and storage

**One owner per fact.** Every durable fact has one domain owner, and every other copy is a
projection or an export that can be rebuilt from it. The rules are `arch.storage-layer`
(`_rogo/architecture/storage-layer.md`); the full map of blocks, ports and tables is
[`../storage-layer.md`](../storage-layer.md).

**The CR store.** Everything about a change request is owned by `ICrStore`
(`change-requests/core/ports/CrStore.port.ts`). Its small facts form one versioned document per
change request, `CrView` (`@rogo/api-schemas`, `change-requests/cr-view.ts`), kept in
`change_requests.cr.doc`. The document changes only through `apply` / `applyChanges` with a
`CrChange` from a closed union, and each kind has one pure rule (`core/domain/cr-store/apply*.ts`)
that the Postgres adapter (`PrismaCrStore`) and the fake (`FakeCrStore`) both run. Larger or shared
data are the port's child collections: `attempts` (`activity_records`), `documents`, `evidence`,
`leases`, `transcripts`, `outbox` and the repository's `decisions`. Each write is fenced three ways
in one transaction — the generation, the operation id's receipt, the version — and the durable
event (`cr.state.changed` or `cr.fact.changed`) and the outbox row commit with it. The eslint rule
`rogo/cr-facts-through-the-store` reports a reach into one of these tables from anywhere but the
`PrismaCrStore*.ts` files. The ports that predate the store (`IRunHistory`, `IStepIns`,
`IPersonAskStore`, …) are kept, each implemented over it.

**Stores and projections.** A store owns a fact; a projection holds a copy someone else owns.
Temporal keeps only the change request's id, its generation and the version it last applied, and
reads its progress back through `readCrProgressFn`. Git holds exports — the CR folder
`_rogo/change-requests/CR-<n>-<slug>/` and `_rogo/decisions/` — written from stored revisions by
`ICrFolderExport`; readers go to the store and its retained revisions, not to those files. Redis is transport, Loki is observation, and the
index columns beside each CR document are the store's own copies for questions that span change
requests. Outside the CR store, each domain keeps its own repositories in its own Postgres schema
(`rule.tables-live-in-their-domain-schema`), shared content sits in `IBlobStore` scoped by owner
domain, and the run record in `run_insights` is append-only (`rule.run-record-immutable`).

## Errors and logging

**One logger, bound to the run.** Runtime code logs through `getLogger()` (`apps/api/src/logger.ts`)
and audit facts go through `getAuditEmitter()` (`platform/core/ports/AuditEmitter.port.ts`); the
rule is `rule.log-through-getlogger`, and the conventions for lines, events, spans, metrics, labels
and dashboards are `std.telemetry-conventions` (`_rogo/standards/telemetry-conventions.md`).
`withRunContext(ids, fn)` (`run-context.ts`) opens a frame copied from the current one, and the
logger's pino mixin writes that frame's ids on every line: `correlationId`, `changeRequestId`,
and inside a step `activityRecordId`, `stepActivityType`, `stepAttempt`. Frames open at the
activity interceptor, the executor, the HTTP middleware, the MCP server, the session tool host, the
harness runner and each sweep (`withSweep`), so code below them does not pass ids by hand.
`changeRequestId` stays a field in the line rather than a Loki label
(`arch.observability-framework#4`); `correlationId` is the label.

**The logging contract.** A line's message is a name, `<area>.<thing>.<event>`; `info` tells the
run's story, `warn` is a refusal for what the caller or the model sent, `error` is a failure of
Rogo's own. The error goes under `err`, serialized with its cause chain. A failure decided on
output carries that output as `evidence` through `failureEvidence()`
(`shared/core/domain/failure-evidence.ts`: at most 4096 characters, middle cut, scrubbed by
`shared/core/domain/secret-scrub.ts`), logged whatever `CAPTURE_AGENT_CONTENT` says. Workflow code
logs through `wf.log` and passes `describeTemporalFailure(...)`, because an Error loses its fields
crossing Temporal's sink. The full contract, with the table of where each frame opens and the
lines a failure leaves, is [`../observability-framework.md`](../observability-framework.md) →
"Logging a run and its failures".

**No silent catch.** A catch turns into "absent" only with a line, a rethrow or the error named.
Expected absence goes through `absentOn(error, ['ENOENT'])` (`shared/core/domain/absent-on.ts`),
git's through `classifyGitError` / `gitFallback` (`shared/infrastructure/git/git-failure.ts`); a probe whose fallback is the
answer says so in a `silent-catch-ok:` comment. The eslint rule `rogo/no-silent-catch`
(`eslint-rules/no-silent-catch.js`) holds it, and `no-restricted-syntax` in `eslint.config.js`
refuses `err: e.message`, `String(e)`, a value import of `pino` and `console` in runtime code.

**Failures kept beyond the logs.** Loki keeps 30 days on prod and 72 h on local and develop (the
e2e stack runs none), so the cause is
also stored on the attempt: `activity_records.error_detail` (the cause chain, built by
`errorDetailOf`) and `last_rejection` (a refused submit's reason). `explain_cr` reads them as
`problem.causeChain` and `problem.evidence`. An audit fact that fails to write is logged by the
emitter and does not fail the step that emitted it (`arch.observability-framework#2`).

## Security

**Who is calling.** Auth0's middleware verifies the token; `platform/features/middleware/actor.ts`
turns what it verified into `req.actor`, and routes read the caller with `actorOf(req)` and record
it with `actorId(actor)` (`shared/core/domain/actor.ts`) — a person's `sub`, `system:<id>` for a
system, or a person acting through a conversation or an editor (`rule.actor-from-req-actor`).

**People and their grants.** In stored mode, `ActorResolver` looks up the verified Auth0
subject by provider and subject. Each identity belongs to one Core person. An unknown identity
gets 403. The actor carries the Core person ID while existing author fields retain the subject.
`PeopleStore` owns people, identities and grants. The three person administration operations
require a stored all-access operator. The create response includes the ID and name only.
Grant writes accept a role and place. The server supplies the person ID from the path and
generates the grant ID. Grant changes and access refusals emit audit facts with opaque IDs
and decision metadata, without identities, request text or credentials.

| Role | Permissions |
|---|---|
| Viewer | Read work and change requests |
| Requester | Viewer permissions, edit work and answer Delivery questions |
| Product owner | Requester permissions, manage areas and order work |
| Delivery operator (`engineer`) | Requester permissions, process and approve change requests |
| All-access operator (`super_admin`) | All permissions, including person administration |

The first four roles cover a client, customer, product or project and everything below it.
The all-access role covers everything. The reserved `admin` role cannot be granted. A single
project locates work in its product and customer. Work without a project or with several
projects requires customer coverage or higher. A project grant exposes the IDs needed to
navigate the tree while hiding parent names. Roles share the fields of a visible work item.
Each command schema defines writable fields and the server records authorship.

`guardPeople` reads `route-access.ts` for each method and mount. An operation requires
permission at its target, somewhere for a scoped query, or everywhere for administration.
An undeclared route refuses even the operator. `SubjectCustomers` resolves resources and
`decisionFor` checks the grant view. A missing or hidden resource returns 404, insufficient
permission on a visible resource returns 403 and an unavailable grant store returns 503.
Lists, totals and choices apply the permitted places independently of UI filters.
Approvals check the stored command before claiming it. Editor and conversation tools check
each invocation. Socket joins and deliveries check the recipient's current access. Ask and
target chat restrict their context and mounts on open and reopen. See `rule.people-default-deny`.

**Who is looking is a value.** Every access check and every list, search and count takes a
`Viewer` (`shared/core/domain/access-scope.ts`) as an argument; nothing keeps the caller in a
per-request context, so work that outlives an api call (a chat re-open after a 202, a tool call,
a live delivery) decides the same as the call did. A viewer is one of three:

| Viewer | Built by | Sees |
|---|---|---|
| `Viewer.person(sub, grants)` | `guardPeople` for a request (`viewerOf(res)`), `sessionViewer(sub)` for a conversation, the tool guard for each tool call | the places the person's current grants cover |
| `Viewer.system(customerId)` | `allowsSystems()` for a system's request | its own customer; an operations System, everything |
| `Viewer.rogo(reason)` | Rogo's own background work: the pipeline, intake, the Dispatcher, sweeps, consumers | everything, and says why |

A route passes `viewerOf(res)`; a tool row receives the viewer of its call as its third argument;
a reader filters by `viewer.restrictedTo(permission)`. A grant is read again for each request,
conversation turn and tool call, so a revoked grant stops the next one. Background work names
itself with a constant, `const ROGO = Viewer.rogo('<what it does>')`, and its first use in a run
writes one `access.rogo_viewer` line with that reason.

**A resource's place is never filtered.** `SubjectCustomers.placeOf` answers the same for every
caller: it reads the owner of the resource (a change request by its row's repository, without the
projection) and applies no grant. The decision is separate: `decisionFor(viewer, permission, place)`.

**One recipient check for every live room.** `RecipientAccess`
(`shared/infrastructure/events/realtime/room-access.ts`) decides each join and each delivery from
the recipient's current grants — change request, in-flight and agent session rooms alike. A
refused join is acknowledged with the refusal, and a recipient who lost access gets `room.refused`
and leaves the room. The check is told which moment it decides: a join also asks whether the
session still admits anyone (an open conversation, a pending ticket), a delivery asks access
alone, so the last events of a conversation that just closed still reach its members.

**No ambient access.** `rogo/no-ambient-access` (eslint) refuses `node:async_hooks` in
`apps/api/src` outside the run ids of a log line and of a sweep (`logger.ts`,
`SweepExecution.ts`, `_correlation.ts`).

**Activation.** The compatibility default is `ROGO_GRANTS=everyone`. Use `ROGO_GRANTS=stored`
with comma-separated Auth0 subjects in `ROGO_ALL_ACCESS_SUBJECTS` and run the seed at rollout.
The seed creates the initial operators only before the first all-access grant. A revoked grant
still counts for this check. Arrange a replacement before removing the last operator.

**Systems are denied by default.** A system is an Auth0 machine token (`<client id>@clients`).
`guardSystems(buildApiRouter(), guardPeople)` in `server.ts` puts a `SYSTEM_NOT_ALLOWED` refusal in front of
every route that does not declare `allowsSystems()`
(`platform/features/middleware/systems.ts`); a route that does serves only the system's own
customer and refuses another with `OUTSIDE_CUSTOMER`. `socketJwtVerifier.ts` refuses every machine
token before a room is joined. An operations System, which belongs to no customer, reaches three
routes — the ops toolset and the two agent interfaces (change requests, work items) — and a call
its interface's `policy.ts` does not let it make alone waits as an approval a person grants. The rule is `rule.systems-default-deny`.

**Session tools per session.** A spawned harness reaches Rogo's session tools (`submit_*`,
`report_step`, the owner question) through `SessionToolHttpHost`
(`agent-execution/infrastructure/agents/harnesses/acp/`): one listener per process on
`127.0.0.1`, wired once in `infrastructure/wiring.ts`, with an unguessable path and a 32-byte bearer
token minted per session, compared with `timingSafeEqual` and dropped when the session ends. Any
other request is answered 404, which leaves nothing to enumerate. The rule is
`rule.session-tool-host-per-session-token` (file
`_rogo/rules/session-tools-per-session-token.md`).

**Secrets stay on the box.** A box's secrets live in `_<env>/.env` (mode 600) beside its deploy
checkout. The deploy recipe compares only that file's keys with `.env.prod.example` at the deployed
SHA ([`../deploy.md`](../deploy.md)). What leaves a run is scrubbed: failure evidence and the
`err` / `cause` serializers pass through `secret-scrub.ts`, and the session tool host's lines name
the tool and the call, not the token. `std.telemetry-conventions` lists keeping secrets, tokens
and personal data out of lines, spans and facts among its conventions. The api and worker open no
connection to rogo-admin: they read what it knows from the file it writes,
`_<env>/admin/deployment.json` ([overview.md](overview.md)).

## See also

- [`quality-goals.md`](quality-goals.md) — the goals these concepts serve and how each is measured.
- [`glossary.md`](glossary.md) — the terms used here.
