---
id: rule.docs-build
title: The docs build
description: The repository's documentation builds with the change in it.
kind: rule
status: active
concerns: [process]
activities:
  coder: >
    Run the docs build before you report the change, and fix what it reports.
severity: blocking
modality: must
evidence: none
check:
  runner: allowlisted_script
  script: docs-build
---

## Statement

The documentation builds: the operator's `docs-build` command passes on the change.
