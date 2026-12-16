---
id: std.solid-in-run-services
title: SOLID in the run services
description: How the run services (recorder, record store, analysis, audit, retrospectives) keep SRP, open/closed, substitution, narrow ports and inward dependencies, as reviewer checks.
kind: standard
status: active
concerns: [architecture, boundaries, conventions, testing]
activities:
  designer: >
    Design a run-service change against these checks: name the one module that gains the
    responsibility, the registry a new kind joins, and the port (with its fake) a new source
    sits behind. A design that edits a switch over kinds or reaches an adapter from core is a
    deviation to name with its reason.
  planner: >
    Give a new port its own step — the port, its fake, its adapter and the one contract spec
    they both pass — before the step that uses it, and a new part kind, rule check or analysis
    kind one step each: the module plus its registration line.
  coder: >
    Follow these checks in run-insights/core/run-record, run-insights/core/run-analysis, run-insights/core/run-audit, run-insights/core/run-retrospectives and their
    infrastructure and features folders. A new kind is a module plus one registration; a new source is a narrow
    port with a fake that passes the adapter's contract spec; core imports ports, never adapters.
  reviewer: >
    Apply each check to the changed run-service files. A module with two responsibilities, a
    switch over kinds or harness ids, a port with no shared contract spec, a check that reads
    a store, or a core import of an adapter is a revise; cite the file.
functionalAreas: [run-record, run-analysis, run-audit, run-retrospectives]
paths:
  - apps/api/src/run-insights/core/run-record
  - apps/api/src/run-insights/core/run-analysis
  - apps/api/src/run-insights/core/run-audit
  - apps/api/src/run-insights/core/run-retrospectives
  - apps/api/src/run-insights/infrastructure/data/prisma/run-retrospectives
  - apps/api/src/run-insights/infrastructure/events/run-retrospectives
  - apps/api/src/run-insights/features/run-retrospectives
severity: blocking
evidence: cite_file
delivery: summary
remedy: Split the module, move the kind into its own module behind the registry, or put the source behind a narrow port with a fake that passes the adapter's contract spec.
examples:
  good:
    - apps/api/src/change-requests/core/structured-contract/registry.ts
    - apps/api/test/port-contracts/IntakeStore.contract.ts
    - apps/api/test/port-contracts/IntakeStore.fake.spec.ts
    - apps/api/src/dispatch/core/rules/overlaps.ts
owner: platform
---

## Summary

The run services are built so that the next part kind, rule check, analysis kind or harness
transcript layout is one new module plus one registration line, and so that every port can be
swapped for its in-memory fake without a caller noticing. Each SOLID principle is stated below
as a check a reviewer can apply to a changed file. The design they come from is
`_plans/cr-retro/run-analysis-service.md` ("SOLID, applied").

## Conventions

1. **One responsibility per module.** Each module does one of the run services' jobs, and a
   module that does two of them is split.
   - The recorder captures, the writer stores, the reader reads.
   - Each assembler builds one part kind; each rule check answers one question.
   - The service routes a question and stores the answer.
   - Check: can the module's job be said in one sentence without "and"?
2. **A new kind is a module plus a registration.** Every kind has a registry, so adding one
   edits nothing but the new module and its registration line.
   - Part kinds, rule checks, analysis kinds, record tools and retrospective types each have a
     registry.
   - Adding one never edits a `switch`, an `if` chain or a map of ids elsewhere.
   - A harness's transcript layout lives on its own launch profile or runner
     (`rule.harness-id-not-branched`).
   - Check: does the change touch any file besides the new module and its registration line?
3. **Every port's fake and adapter pass one contract spec.** A port has an in-memory fake and a
   real adapter, and one shared spec runs against both.
   - The fake lives under `__fakes__/`; the spec is `test/port-contracts/<Port>.contract.ts`.
   - The fake runs it in `pnpm check` (`<Port>.fake.spec.ts`).
   - The adapter runs it against Postgres (`test/e2e/<port>.contract.e2e.spec.ts`).
   - Rule-based and model-based answers share one `Analysis` shape.
   - Check: is there a behaviour the fake has that the contract does not pin?
4. **Narrow ports, and checks see only a view.** Records are written, read and found through
   separate ports, and a rule check sees only a view of the record.
   - Writing, reading and finding records are three ports; what is already captured is a
     fourth (`CaptureLedger`).
   - Run sources are split per source, so an assembler depends on the one it reads.
   - A rule check receives a `RecordView` and nothing else — never a store, a blob, the clock
     or the environment.
   - Check: does a consumer receive a method it never calls?
5. **Core imports ports, never adapters.** The core of the run services never imports an
   adapter; every adapter is wired in from infrastructure.
   - `run-insights/core/run-record` and `run-insights/core/run-analysis` import core domain
     types, their own ports and the shared engine.
   - Prisma, git, Temporal, Loki and the harnesses are adapters wired in
     `infrastructure/wiring.ts`.
   - The recorder never publishes an event: it writes an outbox row with the record, and a
     relay publishes it.
   - Check: `pnpm depcruise` passes, and no core file names an infrastructure path.

## Rationale

The run services will grow by kinds — more part kinds as Rogo keeps more, more rule checks for
the audit, more analysis kinds for retrospectives — and by sources. If each addition edits shared
code, every addition can break every earlier one, and an immutable record frozen by a broken
assembler cannot be re-made. Keeping additions to a module and a line, and every port honest to
one contract spec, is what lets the record be trusted while the services around it change.
