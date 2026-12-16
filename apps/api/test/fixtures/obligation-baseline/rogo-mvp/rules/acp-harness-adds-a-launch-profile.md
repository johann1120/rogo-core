---
id: rule.acp-launch-profile-only
title: A new harness brings a launch profile, not a session implementation
description: Every spawned harness is driven by the shared AcpSession and AcpHeadlessRunner; what a harness contributes is a LaunchProfile under its own folder.
kind: rule
status: active
concerns: [architecture, boundaries, integration]
activities:
  designer: >
    Design a new harness as a LaunchProfile — command, args, env, per-run files, config
    options, tool-name map, resume and close capabilities, state dir, provider. If
    something genuinely cannot be expressed there, the design changes the shared contract
    for every harness and says so; it does not add a second session implementation.
  coder: >
    Put the harness's code in harnesses/<id>/launch-profile.ts and its user-session
    launcher beside it. Add nothing to harnesses/<id>/ that implements IAgentSessionRunner
    or IHeadlessAgentRunner. harnesses/acp/, harnesses/record-replay/ and
    harnesses/scripted/ are not harness folders: the shared ACP implementation, and two
    wrappers of the ports (a cassette replay, the e2e stack's scripted session runner).
  reviewer: >
    Reject a per-harness session or headless runner under harnesses/<id>/; cite the file.
    A change to harnesses/acp/ that only one harness can use is the same rejection. The
    port wrappers harnesses/record-replay/ and harnesses/scripted/ implement the runner
    ports on purpose and are not a breach.
functionalAreas: [acp, codex, grok, dsh]
paths:
  - apps/api/src/agent-execution/infrastructure/agents/harnesses
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Express the difference as a field on LaunchProfile and implement it in harnesses/<id>/launch-profile.ts.
denyHint: A harness folder implements its own session or headless runner; name the file.
examples:
  good:
    - apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.ts
    - apps/api/src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.ts
  bad: []
owner: platform
---

## Statement

A spawned harness is driven by the shared session and headless runner. The only code its own
folder holds is a launch profile and a user-session launcher.

- The shared session and runner are `AcpSession` and `AcpHeadlessRunner`, in `harnesses/acp/`.
- A launch profile is a `LaunchProfile`.

Three folders under `harnesses/` are not harnesses, and are outside this rule's "own folder":

- `harnesses/acp/`, the shared implementation.
- `harnesses/record-replay/`, a cassette of whichever harness recorded it.
- `harnesses/scripted/`, the scripted session runner the e2e stack plays turns from, refused in
  production.

The last two wrap the runner ports rather than a harness, so they implement
`IAgentSessionRunner` by design.

## Why

Permission plumbing to the UI, turn counting, tracing, usage folding, cancel, resume, the
parked owner question and the headless policy are harness-neutral work, and they exist once
so they behave the same everywhere. The two implementations Rogo had before came to roughly
4,700 lines and diverged on exactly those points; the third would have been another 2,500.
A launch profile is around 150 to 250 lines, which is what "adding a harness is a bounded
list" has to mean to be true.

Claude Code's SDK adapters are the one standing exception, recorded as a decision rather
than an oversight: they work, they run in-process, and ACP is how the next harness comes in,
not a rewrite of the first. Revisit only if Claude Code grows a native ACP mode.

## Examples

### Do

`createDshLaunchProfile(...)` returning command, args, env, files, config options and the
tool-name map; a new field on `LaunchProfile` when a harness needs something no field
carries.

### Don't

A `GeminiInteractiveSession.ts` or `GeminiHeadlessRunner.ts`; a branch inside
`harnesses/acp/` that only one harness takes.
