#!/usr/bin/env bash
# Creates a local bare-repo fixture so workflows can run without GitHub.
# The e2e stack builds it on every run (`e2e:stack:seed`; the seed registers
# `sample-repo` there because docker-compose.e2e.yml sets
# ROGO_SEED_SAMPLE_REPO), and `pnpm test:live` / `pnpm assess:*` build it and
# register it themselves on local (`scripts/sample-repo.ts`). Local and develop
# govern the manual rig alone, so their seed never registers it, fixture or
# not. Idempotent — re-running rebuilds the fixture from scratch.
set -euo pipefail

DATA_DIR="${DATA_DIR:-/data/rogo}"
FIXTURE="${DATA_DIR}/fixtures/sample-repo.git"
WORK="$(mktemp -d)"

echo "Building fixture working tree in ${WORK}"
cd "${WORK}"
git init -q
git config user.email "fixture@rogo.local"
git config user.name "Rogo Fixture"
git symbolic-ref HEAD refs/heads/develop

cat > package.json <<'JSON'
{
  "name": "sample-repo",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "test": "node --test"
  }
}
JSON

cat > tsconfig.json <<'JSON'
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ES2022",
    "moduleResolution": "node",
    "strict": true,
    "outDir": "dist",
    "rootDir": "src"
  },
  "include": ["src"]
}
JSON

mkdir -p src/validation
cat > src/add.ts <<'TS'
import { checkNumber } from './validation/check-number.js';

export function add(a: number, b: number): number {
  return checkNumber(a) + checkNumber(b);
}
TS

cat > src/validation/check-number.ts <<'TS'
// Refuses what is not a finite number, so a bad input fails loudly here
// instead of printing NaN further down.
export function checkNumber(value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`not a finite number: ${String(value)}`);
  }
  return value;
}
TS

cat > src/index.ts <<'TS'
import { add } from './add.js';

export function main(): void {
  console.log(`2 + 3 = ${add(2, 3)}`);
}
TS

cat > README.md <<'MD'
# sample-repo

A tiny fixture repository used by Rogo to drive change-request workflows
locally, with no GitHub remote. Edit freely — it exists only as a clone source.
MD

# Code map, in the central-list format (_plans/functional-areas/functional-area-hierarchy.md,
# 1.2 and 1.5): every functional area is DEFINED once, in the central list at the
# root, and a folder policy only POINTS at the ids that own its folder, plus the
# labels for touching it. A small hierarchy, so e2e exercises each kind of entry:
#
#   sample-app            level 1, a grouping with no folder of its own
#     arithmetic          level 2, owns src/
#       adding-numbers    level 3, a folderless leaf: reads arithmetic's files
#     reliability         level 2, owns src/validation/
#   styling               cross-cutting, picked alongside a functional area
#   shared                cross-cutting, claimed by the root: everything no
#                         deeper folder claims (packaging, tooling, docs)
#
# Deliberately NO `rigor: full` anywhere: a touched `rigor: full` raises the run
# to L3 review, and the Null developer's canned files land under src/, so every
# hermetic run on this fixture would review at L3.
mkdir -p _rogo src/_rogo src/validation/_rogo
cat > _rogo/functional-area-list.yaml <<'YAML'
functionalAreas:
  - id: sample-app
    name: Sample App
    purpose: The fixture application as a whole — what it computes and how it reports it.
  - id: arithmetic
    name: Arithmetic
    purpose: Adding numbers up and showing the answer.
    parent: sample-app
  - id: reliability
    name: Reliability
    purpose: Behaviour when things go wrong — refusing bad input with a clear error.
    parent: sample-app
  - id: adding-numbers
    name: Adding numbers
    purpose: Adding two numbers together.
    parent: arithmetic
  - id: styling
    name: Look and feel
    purpose: How output is presented — wording, formatting, layout.
    crossCutting: true
  - id: shared
    name: Shared
    purpose: What every functional area leans on — packaging, build and test tooling, docs.
    crossCutting: true
hubs: []
YAML

# Labels per folder, inheriting downward (code-map §2–3). `sensitivity` is a
# FLOOR — a deeper folder may only make it stricter — while `maturity` and
# `contractSurface` are overridable, the nearest folder winning. So the
# arithmetic folder's `human-required` reaches src/validation/ whatever that
# folder says, and its `contractSurface: true` does not: src/validation/
# overrides it. These are the labels the old root `rules:` intended (the
# public entry point human-required and a contract surface, the rest mature);
# that key was never read, so until this format every folder compiled to
# normal / false / null.
cat > _rogo/policy.yaml <<'YAML'
functionalAreas: [shared]
sensitivity: normal
maturity: mature
YAML

cat > src/_rogo/policy.yaml <<'YAML'
functionalAreas: [arithmetic]
sensitivity: human-required
contractSurface: true
YAML

cat > src/validation/_rogo/policy.yaml <<'YAML'
functionalAreas: [reliability]
contractSurface: false
YAML

# Document catalog: authored `_rogo/**/*.md` documents (doc-catalog Phase 1).
# One per severity so selector and gate tests can exercise every tier, plus
# one malformed file proving compile warnings never take an activity down.
mkdir -p _rogo/rules _rogo/standards _rogo/docs

cat > _rogo/rules/rule.logger-only.md <<'MD'
---
id: rule.logger-only
title: Runtime output goes through the logger
description: All runtime output uses the project logger so it can be captured and filtered.
kind: rule
status: active
concerns: [logging, conventions]
activities:
  coder: Route every new runtime message through the logger. Never call console.log directly.
  reviewer: Reject the change if any added line writes to the console directly; cite the file.
severity: blocking
modality: must
evidence: cite_file
remedy: Replace the console call with the logger from src/index.ts.
---

## Statement

All runtime output goes through the project logger, never the console.

## Why

Console writes bypass capture and filtering, so they are invisible in
production and noisy in tests.
MD

# The design's and the plan's one `must` (obligation-list-review-and-scoped-revision 2.3): without
# it the designer and the planner owe nothing here, so their reviewers attest nothing and the Null
# `dispute` scenario has no obligation to dispute at the design and plan gates. Addressed by exact
# type — to the two doers and their reviewers — and routed by a concern only the designer and the
# design reviewers read, so the developer, the code and final reviews are delivered nothing new.
cat > _rogo/rules/rule.entry-point-named.md <<'MD'
---
id: rule.entry-point-named
title: Changes name the entry point they reach
description: A design or a plan names the public entry point its change is reached through.
kind: rule
status: active
concerns: [api-contract]
activities:
  solution_architect: Name the public entry point (src/index.ts) the change is reached through.
  release_planner: Name the public entry point (src/index.ts) each phase's change is reached through.
  design_review_l1: Check the design names the entry point the change is reached through.
  design_review_l2: Check the design names the entry point the change is reached through.
  design_review_l3: Check the design names the entry point the change is reached through.
  plan_review_l1: Check the plan names the entry point each phase is reached through.
  plan_review_l2: Check the plan names the entry point each phase is reached through.
  plan_review_l3: Check the plan names the entry point each phase is reached through.
severity: blocking
modality: must
evidence: cite_file
remedy: Name src/index.ts, or the export of it the change is reached through.
---

## Statement

Every change names the public entry point it is reached through.

## Why

A change nobody can reach from the entry point is a change nobody can use or test.
MD

cat > _rogo/standards/std.naming.md <<'MD'
---
id: std.naming
title: Naming conventions
description: How functions, files and exports are named in this repository.
kind: standard
status: active
concerns: [naming, style]
activities:
  coder: Follow these conventions for every new name you introduce.
severity: advisory
---

## Summary

Names describe behaviour, not implementation. Files are kebab-case, exported
functions are verbs.

## Conventions

1. Files: kebab-case, one module per concept.
2. Functions: verb-first camelCase (`addNumbers`, not `numberAdder`).
3. No abbreviations except well-known ones (`id`, `url`).
MD

cat > _rogo/docs/ref.fixture-notes.md <<'MD'
---
id: ref.fixture-notes
title: About this fixture repository
description: What sample-repo is for and why its code is deliberately trivial.
kind: reference
status: active
concerns: [documentation]
activities:
  analyst: Background only; nothing to enforce.
severity: info
delivery: reference
---

## Notes

This repository exists so Rogo workflows can run locally with no GitHub
remote. The code is deliberately trivial; the interesting parts are the
`_rogo` metadata files.
MD

# The functional area list's checklist (_plans/mvp-rework/15-functional-domain-gates.md): the
# questions a reviewer asks of a change request's list — the same as Rogo's own
# `_rogo/checklists/functional-area-list.md`. Advisory here, its items guidelines: the hermetic
# suite counts the `must` obligations each gate owes (`gate-dispute-failed-list.e2e.spec.ts`), and
# the checklist is here to be delivered and read, not to move those counts.
mkdir -p _rogo/checklists
cat > _rogo/checklists/check.functional-area-list.md <<'MD'
---
id: check.functional-area-list
title: The functional area list names every area the change reaches
description: A design keeps the change request's functional area list complete, each new one a real capability.
kind: checklist
status: active
concerns: [architecture, boundaries]
activities:
  solution_architect: Read the list you leave against these items.
  reviewer: Read the change request's functional area list against these items.
severity: advisory
---

## Items

1. [guideline] **Every functional area the change reaches is listed.**
2. [guideline] **A new functional area is not an existing one renamed.**
3. [guideline] **Each new one has a parent and a folder.**
MD

# Malformed on purpose: unclosed YAML list in the frontmatter. The compiler
# must skip it with a warning, never throw.
cat > _rogo/docs/broken-document.md <<'MD'
---
id: [broken
title: This never parses
---

## Notes

The compiler should skip this file with a warning.
MD

git add -A
# A fixed date makes the commit the same on every rebuild, so a clone the stack
# already holds (its source volume outlives a reseed) still shares its history.
GIT_AUTHOR_DATE="2026-01-01T00:00:00Z" GIT_COMMITTER_DATE="2026-01-01T00:00:00Z" \
  git commit -q -m "chore: initial sample-repo fixture"

echo "Creating bare clone at ${FIXTURE}"
rm -rf "${FIXTURE}"
mkdir -p "$(dirname "${FIXTURE}")"
git clone -q --bare "${WORK}" "${FIXTURE}"

rm -rf "${WORK}"
echo "Fixture ready: ${FIXTURE} (default branch: develop)"
