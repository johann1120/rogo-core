# Detailed design — CR-7 A second operation

## Summary

- Each of the 2 high-level component(s) lands in a new source file and its test.

## Current behaviour

| Claim | Kind | Statement | Subject | Expected | Locators |
| --- | --- | --- | --- | --- | --- |
| k1 | exists | The entry point dispatches every operation. | `src/index.js` · `dispatch` | present | `src/index.js:1` |

## Narrative

Each component lands in a new file; the entry point dispatches today (claim:k1).

### Side effects

None: nothing is written.

## Files

### Unmapped

- `src/P1.ts` (new) — P1 Arithmetic entry point
  - Implements Arithmetic entry point.
  - satisfies: R1, D1
- `src/P1.spec.ts` (new) — P1 Arithmetic entry point
  - Tests Arithmetic entry point.
- `src/P2.ts` (new) — P2 Second operation
  - Implements Second operation.
  - satisfies: R1
- `src/P2.spec.ts` (new) — P2 Second operation
  - Tests Second operation.
- `src/index.js` (existing) — P1 Arithmetic entry point
  - Dispatches the second operation.
  - satisfies: R1
  - `src/index.js` — The entry point callers use.

## Other artifacts

- **setting ops.second** — P2 Second operation; area: `billing`
  - Added, off by default.

## Interface changes

None.

## Data model changes

None.

## Analyses

### Threat model (STRIDE)

| Element | Threat | Scenario | Resolution |
| --- | --- | --- | --- |
| The new source files | tampering | A caller passes input the new code does not expect. | mitigation — The new code validates its input before acting on it. |

### Failure matrix

| Dependency | Behaviour | Resolution |
| --- | --- | --- |
| the existing entry point | When it fails, the new code returns the failure to its caller unchanged. | mitigation — The failure propagates; nothing is half-written. |

### Capacity math

- **calls per request** — `calls = requests × 1` = 1 call per request
  - requests = 1 (`README.md` — Each request makes exactly one call into the new code.)

## Verification

| Requirement | Method | AC shape | Strategy | Specs |
| --- | --- | --- | --- | --- |
| R1 | test | example | A test of the components satisfying R1 asserts the requested behaviour. | `src/P1.spec.ts`, `src/P2.spec.ts` |
| D1 | test | example | A test of the components satisfying D1 asserts the requested behaviour. | `src/P1.spec.ts` |

**The tests, by the title each carries** — the developer writes each in one of its requirement’s specs.

- `R1` — shows R1 holds
- `D1` — shows D1 holds

## Diagrams

None.

## Open questions

None — the detail settled everything it raised.

## Areas beyond the high-level design

- `billing` — `setting ops.second`
