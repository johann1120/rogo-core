---
id: rule.functional-area-in-full
title: Functional area is always written in full
description: New identifiers and screen words say functional area in full, never area alone; other kinds of area are coming, and area alone will be ambiguous.
kind: rule
status: active
concerns: [naming]
activities:
  designer: >
    Write "functional area" in full in a design's words, identifiers and screens. Existing
    identifiers (`metadata.areas`, `area-index.ts`, `placeChanges`) are cited as they are.
  planner: >
    Name new phases, files and fields with "functional area" in full.
  coder: >
    Name new identifiers `functionalAreaId`, `functionalAreas`, never `areaId`; write "functional
    area" in new screen text, comments and error messages. Leave existing identifiers alone.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a new identifier or new screen text that says "area" alone for a functional area.
    Cite the file and the word.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas:
  - dispatch
  - work-items
  - pipeline-view
  - work-order
  - events-plumbing
paths:
  - apps/api/src
  - apps/web/src
  - packages/api-schemas/src
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Say "functional area" in full (`functionalAreaId`).
denyHint: A new name says "area" alone for a functional area; name it.
examples:
  good:
    - apps/api/src/dispatch/core/facts
owner: platform
---

## Statement

The identifiers and screen words the change adds say "functional area" in full. Existing identifiers that say
"area" (`metadata.areas`, `area-index.ts`, `placeChanges`) are cited as they are and not renamed
in passing.

## Why

Other kinds of area are coming (operator decision, stage 4 "Words"). A name that says "area"
today will be ambiguous then, and renaming it later touches every reader.

## Examples

### Do

`functionalAreaId`, "Across repositories: functional areas that count as one".

### Don't

A new `areaId` field, or a screen line "3 areas overlap".
