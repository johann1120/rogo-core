---
id: rule.no-merge-leftovers
title: No merge leftovers in the work
description: A change never leaves a conflict backup file behind.
kind: rule
status: active
concerns: [process]
activities:
  coder: >
    Delete every `*.orig` file a merge or a patch left behind before you report the change.
severity: blocking
modality: must_not
evidence: none
check:
  runner: glob_absent
  pattern: "*.orig"
---

## Statement

The work contains no `*.orig` file: a conflict backup is never part of a change.
