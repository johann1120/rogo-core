---
id: check.map-proposal
title: A map proposal is a real capability, placed where it belongs
description: A design that proposes a new functional area or amends one answers, per entry, whether it is a capability, named, placed and floored as the code map needs — approval writes it into the map.
kind: checklist
status: active
concerns: [architecture, boundaries]
activities:
  solution_architect: >
    When the design's Map proposal section proposes or amends a functional area, answer each item
    by its number in documentConformance, citing that section (design/design.md#Map proposal in
    the CR docs folder), never an existing file. A design that proposes no map change answers the
    document not_applicable: "no map proposal".
  reviewer: >
    On a design review, read the Map proposal section against every item and attest each by id;
    dispute an item the proposal fails and name it on the must_fix comment on design#map-proposal.
    Approval writes the proposal into the code map, so an item you doubt is a dispute, not a note.
# The map is the high-level design's: the detailed design proposes no map change.
excludeActivities: [detailed_design]
functionalAreas: []
paths:
  - _rogo
requestKinds: []
severity: blocking
evidence: cite_file
answeredInWork: true
delivery: inline
remedy: Answer each item for every proposed or amended functional area in the design's Map proposal section, or mark the document not applicable when the design proposes no map change.
denyHint: The Map proposal section proposes a map change but leaves items unanswered; name which.
owner: platform
---

## Items

Answer each item for every functional area the design proposes or amends.

1. [must] **A capability, not a folder.** The entry names something a requester would ask for by
   name, not a directory listing; its id is one they would recognise.
2. [must] **Parent and level.** A capability of an existing functional area is its child, not a
   new top-level entry; the parent named is the one whose purpose contains it.
3. [must] **Its code.** The folder it names is really its code — or no folder, reading its
   parent's files, is the honest answer.
4. [must] **Floors justified.** Any `rigor` or `sensitivity` floor it sets is justified by what the
   code does, not set defensively.
5. [must] **Why not the nearest area.** The reason the nearest existing functional area does not
   fit is stated and true.
6. [explain] **Components placed.** The design's components land in mapped areas; a component left
   in `unmapped` says why it has no home yet.

## Why

Approving a design writes its map proposal into `_rogo/functional-area-list.yaml` and the folders'
`_rogo/policy.yaml`, and the map then governs every later change in that code: what an agent
reads, how much process a change needs, whether it stayed in scope. A reviewer can only block on
an item it disputes, so the questions a reviewer asks of a map change are listed here — the same
ones `design_review_l1` already asks — and the designer answers them before the reviewer reads.
