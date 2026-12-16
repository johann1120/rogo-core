# Design principles — why one owner per policy

Rogo is built to the five SOLID principles, read through one question: **who owns this
decision?** Most of the defects that cost Rogo time were not wrong code but the same decision
made in two places that drifted apart — a limit read in three callers, a parser copied into a
fourth, a safeguard every caller had to remember. This page explains why the repository holds
itself to one owner per policy and how a missing owner is found. The rules themselves — the
numbered items every design, plan and change answers — are the standard
`std.solid-in-run-services` ([`_rogo/standards/solid-in-run-services.md`](../../_rogo/standards/solid-in-run-services.md)).
Its file name is historical; it is the repository-wide SOLID and service-ownership standard.

## The five principles, as they show up here

| Principle | What it means in Rogo | Where to see it |
|---|---|---|
| **S** — one reason to change | Building, storing, checking and presenting a thing are four units, not one. A pure rule evaluates the view it is handed and reads no store. | The document selector (`governance/core/document-driven-governance/select.ts`) decides what reaches an activity; the renderer (`render.ts`) only formats it; the profile (`profile.ts`) only stores it. |
| **O** — extend by registering | A new kind (a contract, a check, a harness) joins its owner's extension point instead of adding a branch to every consumer. | The structured-contract registry (`change-requests/core/structured-contract/registry.ts`): a new structured activity is a folder and one roster line. A harness is a capability declaration in `agent-execution/core/domain/execution-profile.ts`, not a branch on its id. |
| **L** — every implementation honours its contract | A fake behaves like the real adapter in everything its consumers rely on, so the gate can run on fakes. | The port contracts under `apps/api/test/port-contracts/`: each `<Port>.contract.ts` runs against the fake (`<Port>.fake.spec.ts`) and, where one exists, the real adapter (`<Port>.prisma.spec.ts`). |
| **I** — narrow interfaces | A consumer depends on the small contract its job needs; commands, readers and diagnostic views are split when consumers need different powers. | `DocumentActivityFacts` in `select.ts`: the selector is handed an activity's type, role, concerns and stage, not its agent configuration or contracts. |
| **D** — dependencies point inward | Core owns its ports; adapters implement them and are wired outside it, in the composition roots. | The onion described in [structure.md](structure.md); the layering rules are `arch.structure`. |

## Beyond SOLID

- **DRY** — each piece of knowledge (a rule, mapping, constant, formula) lives in one place and is imported, never copied.
- **One point of responsibility** — one module does a given job; every caller goes through it.
- **Functional core** — decisions are pure functions of their inputs; reading and writing happen in the code around them, and data is not mutated in place.
- **KISS** — the simplest design that works; no layer or abstraction without a present need.
- **YAGNI** — nothing is built for a case nobody has today.
- **Check at the edge** — input is validated where it enters; the core trusts its data.

## Why ownership, not just SOLID

SOLID says how a unit should be shaped. It does not say which unit a decision belongs to, and
that is where Rogo's defects lived. So the standard adds three questions an architect answers
before choosing components, and a fourth the plan and the code answer after:

- **Is there an existing capability that can own this?** Reuse is the default. A new owner
  records why the existing one does not fit.
- **Does each policy have one authority?** When two callers make the same decision, one of them
  is a copy — it is a matter of time before they disagree.
- **Does each shared guarantee have an owning boundary?** A safeguard every caller has to
  remember is a safeguard some caller forgets.
- **Does the migration leave one authority?** A new owner that leaves the old code paths running
  beside it has added a source of truth, not replaced one.

A "service" here is an in-process boundary — often one cohesive module or a single function —
unless the request needs independent deployment. A new deployable service is not the default.

## How a missing boundary is found

Signs, in the order they are usually noticed:

- **The same literal or rule in several places.** A timeout, a cap, a list of kinds, a regex for
  a path — written twice means owned by nobody.
- **A responsibility spread across callers.** Each caller does its own part of one job (reads a
  setting, defaults it, clamps it), and none of them does all of it.
- **Two sources of truth.** A table and a cache, a document and a hard-coded list, that can
  disagree.
- **A safeguard every caller must remember.** A check, a scrub, a lock taken "before you call
  this" — the boundary that would make forgetting it impossible is missing.
- **A switch over kinds in a consumer.** Each new kind edits code outside the kind's owner.

The fix is the same each time: name the owner, move the decision there, and have every caller
ask it. The repository's `Service boundaries` section in a design records the owners a change
reuses or introduces, and why.

## A worked example: what is "scoped"?

A `_rogo` control document is *scoped* when a change can fall outside it — it names paths,
functional areas or request kinds. Three places need that answer:

- the conformance rule, which refuses a `not_applicable` answer on an unscoped document
  (`governance/core/obligation-ledger/conformance-rule.ts`);
- the prompt renderer, which tells the agent an unscoped document applies everywhere
  (`governance/core/document-driven-governance/render.ts`);
- the document lint, which warns about an unscoped blocking document
  (`governance/core/document-driven-governance/lint.ts`).

Written three times, the three would eventually disagree: the lint would pass a document the
gate then refuses. So there is one predicate, `hasScope` in `select.ts`, and the conformance rule
and the lint ask it; the renderer's `scopeLine` still lists the same three fields itself, the one
copy left. Adding a fourth axis means changing `hasScope`, and its consumers follow.

The same shape recurs at a larger scale. Each document's delivered obligations come from one
probe, `apps/api/scripts/obligations-probe.ts`, which both `pnpm obligations:list` and the
delivered-obligations baseline spec call — so what an operator prints and what the gate pins
cannot differ. A CR's facts (the CR store), a helper for cutting
text or reading a locator (`@rogo/api-schemas/primitives`, the citation reader) follow the same
pattern: one owner, many askers.

## Where to go next

- The rules: `std.solid-in-run-services`.
- The layering that principle D produces: [structure.md](structure.md), and its rules,
  `arch.structure`.
- The shared helpers and the citation reader: [`../mvp_architecture.md`](../mvp_architecture.md),
  "Shared helpers and the citation reader".
