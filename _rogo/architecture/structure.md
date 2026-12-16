---
id: arch.structure
title: Code structure — domains, the onion and its boundaries
description: Where new code goes in apps/api/src — its domain's core, infrastructure or features ring — and which boundaries the gate already enforces.
kind: architecture
status: active
concerns: [architecture, boundaries, dependencies]
activities:
  solution_architect: >
    Name the domain each responsibility belongs to and say whether the change touches a frozen
    surface. Frozen surfaces take no new work; a design that needs one says so and why.
  detailed_design: >
    Place each new file in its domain's ring — core (domain and ports), infrastructure (one folder
    per layer, implementing core ports) or features (HTTP and tools). A new domain is a new folder
    with all three rings. Cite the Constraints your design touches.
  planner: >
    Keep each phase inside the boundaries below; a phase that adds a domain or a layer adds its
    folder, its port and its fake in the same step.
  coder: >
    Put code in its ring; reach another layer or a bounded module only through its core port.
    The gate (pnpm depcruise) refuses the import edges named under "Enforced by the gate".
  reviewer: >
    Attest each Constraint by its id; dispute one the work breaks, citing the design section,
    plan step or file. An import edge the depcruise rules cover is the gate's, not a finding.
paths:
  - apps/api/src
severity: blocking
evidence: cite_file
delivery: summary
base: structure
explainedIn: _docs/architecture/structure.md
owner: platform
---

## Summary

`apps/api/src` has one folder per domain, and each domain is an onion: `core` is the center
(domain logic and the ports it owns), `infrastructure` is the outer ring implementing those
ports, one folder per documented layer, and `features` is the presentation ring (routes, tools).
Layers talk only through core ports, and the composition root (`infrastructure/wiring.ts`, with
the router mount `features/index.ts`) is the one place that names every implementation. Bounded modules are reached only through their published
ports. The import boundaries are enforced by `pnpm depcruise`; the two constraints below are the
ones no lint can see.

## Constraints

1. [architect] [must] **Frozen surfaces take no new work.** A change adds no feature, field or
   route to a frozen surface; it may keep one running and fix it.
   - The frozen surfaces: `apps/api/src/organization/features/org`,
     `apps/api/src/platform/features/notifications`, `…/diagnostics`, `…/operator`, `…/triage`,
     `…/debug`, and their adapters under `infrastructure/<layer>/frozen/`.
   - `frozen-features-not-imported` fences imports into them; whether a change adds work there
     is this item's.
2. [design] [explain] **A new domain is a folder with its rings.** A new level-1 functional area
   gets its own `apps/api/src/<domain>/` with `core`, `infrastructure` and `features` as it
   needs them, never a subfolder of another domain's ring.
   - Its ports under `core/ports/`, each with a fake and a shared contract spec under
     `apps/api/test/port-contracts/`.

## Enforced by the gate

These hold through `pnpm depcruise` (`.dependency-cruiser.cjs`) and are not obligations — a
broken edge fails the gate before review:

- core imports no infrastructure, features, composition root or Prisma — `core-not-to-infra`;
- an infrastructure layer reaches another only through a core port — `infrastructure-layers-via-ports`;
- a bounded module is reached only through its ports and reaches others only through theirs —
  the `*-not-imported` / `*-imports-only-its-ports` pairs (`product`, `dispatch`, `cr-intake`,
  `in-flight`, `capabilities`, `run-record`, `run-analysis`, `run-audit`, `run-retrospectives`,
  `attachments`, `work-items`, …);
- nothing outside a frozen surface imports it — `frozen-features-not-imported`;
- apps never import each other; they share through `packages/*` — `no-cross-app-imports`;
- source never imports tests or scripts — `prod-not-to-test`, `src-not-to-scripts`.
