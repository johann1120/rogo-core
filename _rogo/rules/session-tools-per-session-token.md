---
id: rule.session-tool-host-per-session-token
title: A harness reaches Rogo's session tools only with its own session's token
description: SessionToolHttpHost listens on loopback, one listener per process, and mints an unguessable path and bearer token per session; anything else is answered 404.
kind: rule
status: active
concerns: [security, authn-authz, boundaries, state]
activities:
  designer: >
    A design that adds a session tool, a new host process or another way into the tool
    surface states how the call is authenticated: loopback, the session's own path and
    bearer token, and nothing reachable off the box.
  coder: >
    Register a session's tools through SessionToolHttpHost and pass the returned url and
    token to the harness in its mcpServers entry. Do not widen the listener beyond
    loopback, do not share a token between sessions, and do not open a port per session.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a tool surface bound to anything but loopback, a token shared across sessions or
    outliving one, a listener per session, or a token compared with a plain equality check; cite
    the file.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [acp]
paths:
  - apps/api/src/agent-execution/infrastructure/agents/harnesses/acp
  - apps/api/src/infrastructure/wiring.ts
level: judgement
severity: blocking
modality: must
evidence: cite_file
delivery: inline
remedy: Register the session with SessionToolHttpHost and hand the harness the url and token it returns.
denyHint: A session tool surface is reachable without that session's own token; name the file and line.
examples:
  good:
    - apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.ts
owner: platform
base: crosscutting/security
explainedIn: _docs/architecture/crosscutting.md
---

## Statement

Rogo's session tools reach a spawned harness through `SessionToolHttpHost` on loopback, one
listener per process, with an unguessable path and a bearer token minted per session,
compared in constant time and dropped when the session ends.

To hold: the spec that keeps it — named in the detailed design's `verification`, under
`apps/api/test/` — exists and passes at code review.

## Why

The tools are `submit_*`, `report_step` and the owner question: the calls that decide a
change request's outcome. Before ACP they were in-process, so nothing could reach them.
Over a process boundary they are an HTTP surface inside the container, and without a
per-session secret any process in that container could drive another change request's
submit. A 404 rather than a 401 leaves nothing to enumerate.

One listener per process rather than one per session is the other half: N concurrent
sessions must not mean N ports. The api hosts `auto_session` and the worker runs `headless`,
and the same host code is wired in both.

## Examples

### Do

`host.register(toolServer, bindings)` returning `{ name, url, token }`, passed straight into
the harness's `mcpServers` entry; `timingSafeEqual` on the bearer.

### Don't

A listener on `0.0.0.0`; one shared token for the process; a port per session; a token that
outlives the session it was minted for.
