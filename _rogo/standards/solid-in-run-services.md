---
id: std.solid-in-run-services
title: SOLID and shared service ownership
description: Every code change gives responsibilities and policies one owner, reuses existing capabilities, and carries those boundaries from architecture through implementation.
kind: standard
status: active
concerns: [architecture, boundaries, conventions, testing]
activities:
  solution_architect: >
    Inspect existing capabilities before choosing components. Answer items 1-8 and 11-16 in
    documentConformance, citing your design's Service boundaries section: the approach's
    owners, reused capabilities, extension points and shared guarantees. Keep files and
    implementation mechanics for detailed design. A new service needs a reason; a patch
    spread across callers needs an ownership decision.
  detailed_design: >
    Answer items 1-5, 9 and 11-16 in documentConformance, citing your Service boundaries section.
    Place each accepted owner behind its narrow interfaces and identify the callers that
    migrate. Keep the architect's ownership decisions; explain any deviation. Items 6-8
    are the architect's, item 10 the code's.
  planner: >
    Answer items 1-5, 9 and 11-16 in documentConformance, citing the owning plan steps. Carry the
    accepted service boundaries into ordered steps, including caller migration and removal
    of superseded paths. A phase leaves one authority. Name the shared contract proof with
    the interface it proves; do not mark planned or unverified work complete.
  coder: >
    Answer items 1-5 and 10-16 against the diff, citing implementation and actual verification.
    Reuse the accepted owners; migrate callers and remove or delegate superseded policy.
    Give each new port a fake and shared adapter contract. Keep building, storing, checking
    and presenting separate; composition roots wire the implementations.
  reviewer: >
    Attest the producer's owed items by id at that level; dispute an answer that fails its
    stated condition, citing the design section, plan step or changed code. Check for missing
    service boundaries, not just whether proposed components sound reasonable. Below-level
    details are notes passed down, never new obligations invented by the reviewer.
  code_review_l1: &code-review >
    Attest items 1-5 and 10-16 against the diff and actual verification. Check that callers
    use the agreed owner instead of copying its policy, and that fake and real adapters
    obey their shared contract. Cite the item and changed file for a dispute.
  code_review_l2: *code-review
  code_review_l3: *code-review
excludeActivities: []
functionalAreas: []
paths:
  - apps
  - packages
  - harness-runtimes
  - scripts
  - eslint-rules
  - docker
severity: blocking
evidence: cite_file
answeredInWork: true
delivery: inline
remedy: Name the missing owner, reuse an existing capability or explain the new boundary, then carry that decision through migration and shared contract proof.
examples:
  good:
    - apps/api/src/change-requests/core/structured-contract/registry.ts
    - apps/api/test/port-contracts/IntakeStore.contract.ts
    - apps/api/test/port-contracts/IntakeStore.fake.spec.ts
    - apps/api/src/dispatch/core/rules/overlaps.ts
owner: platform
base: design-principles
explainedIn: _docs/architecture/principles.md
---

## Summary

Every source change is reviewed for missing service boundaries before its implementation is
planned. A repeated rule, scattered responsibility or safeguard callers must remember is a
candidate for one shared owner. A service is an in-process boundary unless the request needs
independent deployment; a small cohesive function can be the right owner.

The historical id and file name are retained because decisions and run records reference them.
Items 1-5 retain their principle and number; they and items 11-16 apply at every level's own altitude. Items
6-8 are the architect's, item 9 the detailed design/planner's, and item 10 the developer's.
Designers cite the work they propose, planners their steps, and developers their code.

## Conventions

1. [must] **Each unit has one reason to change.** A component or module owns one cohesive
   responsibility.
   - Building evidence, persisting it, validating it and presenting it are separate jobs.
   - A run assembler builds one part; a pure rule evaluates its view without reading stores.
2. [must] **New behaviour extends an existing boundary.** A new supported kind joins the
   owner's extension point instead of adding parallel branches across consumers.
   - Register resource extractors, collision rules, run parts and harness capabilities at their
     existing owners; do not copy parsers or branch on harness ids.
3. [must] **Every implementation honours its contract.** Replacing an implementation with
   its fake preserves the behaviour its consumers rely on.
   - Name the shared behavioural contract in design/planning; run it against fake and real
     adapters where their dependencies are available, respecting the fake-only gate.
   - Run analysis's rule-based and model-based implementations keep the same Analysis shape.
4. [must] **Interfaces expose only what consumers need.** A consumer depends on a narrow
   contract for its job.
   - Separate commands, readers and diagnostic views where consumers need different powers.
   - Run rule checks receive their captured view, never stores, blobs, the clock or environment.
5. [must] **Dependencies point toward owned abstractions.** Core depends on ports owned by
   the inner layer; adapters are composed outside it.
   - Existing dependency-cruiser and lint rules enforce layer and shared-helper restrictions.
   - The run recorder writes its outbox; the relay publishes events, rather than the recorder.
6. [architect] [judgement] **Existing capabilities are considered first.** The approach states
   whether an existing capability can own each responsibility it adds or changes.
   - To hold: the Service boundaries section identifies the existing capability considered
     for each proposed owner, or says none was found; a new owner records why reuse is unsuitable.
7. [architect] [judgement] **Each policy has one authority.** Consumers of the same decision
   share its authoritative owner.
   - To hold: the Service boundaries section assigns one owner to each changed policy and
     identifies its consumers; any duplicated policy it retains cites an accepted exception.
8. [architect] [judgement] **Shared guarantees have an owning boundary.** A guarantee required
   by several callers is provided through a shared owner.
   - To hold: the Service boundaries section names the owner through which each shared guarantee
     is obtained, or explicitly states the change introduces none.
9. [design] [judgement] **Migration leaves one authority.** The detailed design and plan carry
   each accepted ownership decision through to its consumers.
   - To hold: each replaced policy path has a named removal or delegation in the detailed
     design or owning plan step; a change replacing none states that explicitly.
10. [code] [must] **Migrated callers use the agreed owner.** Changed consumers obtain the
    shared policy through its accepted boundary.
    - Superseded implementations are removed or delegate, rather than remaining independent.
    - Cite the changed callers and actual verification; an unfinished migration stays unfinished.

11. [judgement] **Each piece of knowledge lives in one place.** A rule, mapping, constant or formula is
    defined once and imported where it is used, never copied (DRY).
    - To hold: nothing the change adds copies a definition that already exists.
    - One definition per fact: the base set is `BASE_SLOTS` in `packages/api-schemas/src/governance/documents.ts`.
12. [judgement] **Each responsibility has one point of ownership.** One module does a given job, and every
    caller goes through it instead of doing it again.
    - To hold: no job the change does is done a second time beside its owner.
13. [judgement] **Logic is pure; side effects sit at the edges.** Decisions are functions of their inputs,
    with no database, file, clock or network inside; the code around them does the reading and
    writing, and data is not mutated in place.
    - To hold: no database, file, clock or network access inside the decision logic the change adds.
    - A rule check reads only the view it is handed: `apps/api/src/dispatch/core/rules/overlaps.ts`.
14. [judgement] **The simplest design that works.** A change solves its problem with the fewest moving
    parts; no indirection, layer or abstraction without a present need (KISS).
    - To hold: each layer or abstraction the change adds has a use today.
15. [judgement] **Nothing is built before it is needed.** No option, extension point or code path for a
    case nobody has today (YAGNI).
    - To hold: each option or code path the change adds has a caller.
16. [judgement] **Inputs are checked at the edge.** A request, file or external reply is validated where
    it enters, and bad input is refused there with a clear error, so the core trusts its data.
    - To hold: each new entry point validates its input.
    - Wire input is parsed by its schema in `packages/api-schemas/src` before the core sees it.

## Rationale

The api-freeze investigation exposed repeated evidence work, fragmented execution controls and
transaction cleanup without an explicit owner. Naming a boundary before planning makes its
guarantees reusable across callers and models. The operator required this review for future
changes on 2026-11-12; AGENTS.md makes the same standard the direct-editing entry point.
