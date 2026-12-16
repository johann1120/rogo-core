---
id: ref.repo-purpose
title: What this repository is for
description: Background on adf-mvp-test and why its contents are deliberately trivial.
kind: reference
status: active
concerns: [documentation]
activities:
  analyst: Background only; nothing to enforce.
severity: info
delivery: reference
---

## Notes

This repository is the manual-testing target for the Rogo pipeline: real
GitHub, real webhooks, real agents. Its code is deliberately trivial — the
interesting behaviour is the pipeline acting on it, not the code itself.
Changes here are usually small and fully specified so a test run has a crisp
pass or fail.
