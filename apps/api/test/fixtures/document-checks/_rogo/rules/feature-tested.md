---
id: rule.feature-tested
title: A feature change names its test
description: A change to the feature names the test that proves it.
kind: rule
status: active
concerns: [testing]
activities:
  coder: >
    Name the test that proves the change, `path — title`, the title as its `it(` spells it.
paths:
  - src/feature
severity: blocking
modality: must
evidence: name_test
---

## Statement

A change to `src/feature` names the test that proves it.
