---
id: rule.changelog-kept
title: The changelog is kept
description: The repository keeps its changelog at the root.
kind: rule
status: active
concerns: [process]
activities:
  coder: >
    Keep `CHANGELOG.md` at the repository root; add the change's line to it.
severity: blocking
modality: must
evidence: none
check:
  runner: path_exists
  pattern: /CHANGELOG.md
---

## Statement

`CHANGELOG.md` exists at the repository root.
