---
id: std.code-style
title: TypeScript style
description: Formatting and module conventions shared by server, web and tests.
kind: standard
status: active
concerns: [style, naming, conventions, logging]
activities:
  coder: Match the surrounding style; the repo has no formatter, so the file you are in is the reference.
  reviewer: Mention style drift as a suggestion; never reject on style alone.
severity: advisory
delivery: summary
---

## Summary

Double quotes, semicolons, two-space indent, trailing commas, ES modules, strict
TypeScript. No linter or formatter is configured; consistency is by example.

## Conventions

1. **Only server code puts a suffix on local imports.** Server files import local modules with a
   `.js` suffix (`"./store.js"`); web and test files import without a suffix.
2. **Use named exports, never default ones.** Named exports everywhere; no default exports except
   none.
3. **Types are imported as types.** `type` imports for types
   (`import type { Request } from "express"`).
4. **Each kind of name has its own casing.**
   - camelCase for values.
   - PascalCase for types and components.
   - SCREAMING_CASE for module constants (`DEMO_TOKEN`, `DATA_FILE`).
5. **The server logs only when it starts listening.** The server logs one line on listen and
   nothing else; do not add request logging or a logging library.
6. **Comments name a rough edge, not the code.** Comments explain a known rough edge in one line
   ("Money as floats — known rough edge."), not what the code does.
