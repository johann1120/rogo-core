---
id: rule.no-new-dependencies
title: No new runtime dependencies
description: This repository stays dependency-free so pipeline tests never break on an upstream package.
kind: rule
status: active
concerns: [dependencies]
activities:
  planner: Plan phases so no step introduces a package dependency; say so in the phase that touches build files.
  coder: Do not add entries to package.json dependencies or devDependencies. Solve it with the standard library.
  reviewer: Reject the change if package.json gained a dependency; cite the file you checked.
severity: blocking
modality: must_not
evidence: cite_file
paths: [package.json]
remedy: Remove the dependency and implement against the standard library instead.
---

## Statement

The repository takes no new package dependencies; everything is built on the
language's standard library.

## Why

This repository exists to test the Rogo pipeline end to end. Every upstream
package is a way for a test to fail that says nothing about the pipeline.
