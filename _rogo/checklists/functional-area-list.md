---
id: check.functional-area-list
title: The functional area list names every area the change reaches, and each new one is real
description: A design keeps the change request's functional area list complete — every area its code reaches, each new one a real capability with a parent and a folder, never an existing one renamed.
kind: checklist
status: active
concerns: [architecture, boundaries]
activities:
  solution_architect: >
    Answer each item by its number in documentConformance for the functional area list you leave
    in functionalAreas, citing the design's Functional areas section (design/design.md#Functional
    areas in the CR docs folder), never an existing file.
  detailed_design: >
    Answer each item for the list as your detail refines it — every file lands in an entry, each
    new functional area has its folder — citing the Functional areas section of
    design/detailed-design.md.
  reviewer: >
    Read the change request's functional area list (assessment/areas.md, and the design's
    Functional areas section) against every item and attest each by id; dispute an item the list
    fails and name it on a must_fix comment. The coder writes each new functional area into the
    code map from this list, so an item you doubt is a dispute, not a note.
functionalAreas: []
paths:
  - _rogo
requestKinds: []
severity: blocking
evidence: cite_file
answeredInWork: true
delivery: inline
remedy: Answer each item for the functional area list the design leaves, citing its Functional areas section.
denyHint: The functional area list leaves items unanswered; name which.
owner: platform
---

## Items

Answer each item for the change request's functional area list as the design leaves it.

1. [must] **Every functional area the change reaches is listed.** Each functional area a component
   (or a file) lands in is on the list.
   - That includes the shared type, the caller and the test the change has to touch.
   - Each of those is a touched entry, with its reason.
2. [judgement] **A new functional area is not an existing one renamed.** No new entry describes what
   a declared functional area already does.
   - A new entry is one marked `new`.
   - An existing functional area whose definition no longer holds is an `amend` entry, not a new
     one.
   - To hold: a `new` entry's `dir` is mapped to no other functional area in
     `_rogo/functional-area-list.yaml`; whether it overlaps one in meaning is not judged.
3. [judgement] **A new functional area is a real capability.** A new entry names something a
   requester would ask for by name.
   - A capability of an existing functional area is that area's child (`parent`).
   - It has the folder that is its code (`dir`) once the detailed design places it.
   - To hold: a `new` entry whose `dir` lies under an existing functional area's folder names that
     area as its `parent`, and its `dir` is placed (`_rogo/functional-area-list.yaml`); whether it
     is a capability a requester would name is not judged.
4. [judgement] **Every floor an entry sets is justified.** A floor a new or amended entry sets is
   justified by what the code does, and never lowers one.
   - The floors are `rigor` and `sensitivity`.
   - To hold: no floor an entry sets is lower than `_rogo/functional-area-list.yaml` gives that
     functional area, and each floor carries its reason; whether the reason is enough is not judged.
5. [explain] **Nothing is left unmapped, and nothing is padded.** On a repository with a code map,
   no entry or component stays unmapped. An entry nothing lands in says why it is listed.
   - Unmapped is the value `unmapped`.
   - The reason is the entry's `unusedReason`.

## Why

The functional area list is the one place a change request says what it involves. The coder writes
its new functional areas into `_rogo/functional-area-list.yaml` and the folders'
`_rogo/policy.yaml` in the phase the plan names, and the map then governs every later change in
that code: what an agent reads, how much process a change needs, whether it stayed in scope. The
gates refuse a list that is out of step with the code; these are the questions only a reviewer can
answer — whether an entry is real.
