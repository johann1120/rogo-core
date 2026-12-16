# Code-map baseline — today's compile, pinned

Step 0.1 of `_plans/functional-areas/functional-area-hierarchy.md`. The spec
`test/unit/code-map-baseline.spec.ts` (runs in `pnpm test`, so in `pnpm check`) compiles two
repositories' code maps with the real compiler (`compileAreaIndexFromFiles`) and compares the
result with the snapshots here:

- `rogo` — this repository.
- `rig` — `rogo-mvp-test`, at `develop` (the branch Rogo reads).
- `rogo-per-folder` — this repository's map before the central list (`49155d9b`, the old
  per-folder format), frozen and never recaptured. It keeps the per-folder compile covered at
  scale — maturity, contract surfaces, high risk, a folder joining an area defined elsewhere —
  which the rig's small map does not exercise. The capture script does not know it.

**Phase 2 must reproduce both snapshots byte for byte.** It rewrites the compiler (a central list
of functional area definitions, several ids per folder, descendant coverage) while the maps stay
as they are, so a changed byte here is a changed behaviour. Never regenerate them to make Phase 2
pass.

**Phase 3 diffs them.** It converts the maps, recaptures the inputs, regenerates, and the git diff
of `*.snapshot.json` is the list of every change it makes to what a file belongs to.

## What is pinned

A projection of named fields in a fixed order, so a field the compiler gains does not move it:

- `warnings`, `errors` — the compile's own findings, as the compiler words them.
- `declaredAreas` — `declaredAreas(index)` in the compiler's order (shallowest first, as the
  picker shows them), each with `area` (the id), `name`, `purpose`, `features`, `parent`,
  `depth`, `crossCutting`, `dir`, `sourceFile`.
- `files` — every tracked file, in code-unit order, one line each: `path` and its
  `resolveLabels` answer (`area`, `sensitivity`, `rigor`, `maturity`, `contractSurface`, `risk`,
  `unclaimed`). One line per file, so every line of a diff names its file.

The snapshots are excluded from biome (`biome.json`), which would reflow the one-line records,
and this folder from `scripts/lint-no-product-management.sh`, since the file list names that
script.

## Layout

```
<repo>/files.txt      the tracked files at the captured commit (git ls-tree -r, git's order)
<repo>/policies/…     a byte-exact copy of every _rogo/policy.yaml in that list
<repo>/functional-area-list.yaml
                      a byte-exact copy of _rogo/functional-area-list.yaml, when the commit has
                      one (same commit as the policies; the reader serves it at its repo path)
<repo>/source.json    the ref and commit they were captured from
<repo>.snapshot.json  the expected output
```

A policy file's copy sits at its repository path with the `_rogo/` segment dropped:
`apps/api/_rogo/policy.yaml` is `policies/apps/api/policy.yaml`, the root's `_rogo/policy.yaml`
is `policies/policy.yaml` (`test/_helpers/code-map-baseline.ts`). Never under a folder named
`_rogo`: the compiler, `pnpm code-map:lint` and the area store would read the copies as part of
Rogo's own map.

The inputs are frozen rather than read from the live tree: a policy edit would move the pin, and
the rig's checkout does not exist in CI. The spec also checks that `policies/` holds exactly the
policy files `files.txt` names.

## Recapture and regenerate

Capture the inputs, from one commit, with git (never the working tree, never a fetch):

```
pnpm --filter @rogo/api exec tsx scripts/code-map-baseline.ts                 # both
pnpm --filter @rogo/api exec tsx scripts/code-map-baseline.ts rogo [--ref <ref>] [--repo <path>]
pnpm --filter @rogo/api exec tsx scripts/code-map-baseline.ts rig  [--ref <ref>] [--repo <path>]
```

`rogo` defaults to this checkout at `HEAD`; `rig` to
`~/_source/shyfox/rogo-mvp-test/_repos/rogo-mvp-test` at `origin/develop` (fetch it first if it
may be behind). The rig is only read.

Then regenerate the expected output and read the diff:

```
cd apps/api && pnpm exec vitest run --project default test/unit/code-map-baseline.spec.ts -u
git diff -- test/fixtures/code-map-baseline/
```

Captured 2026-10-10: `rogo` at `49155d9b` (3749 files, 183 policy files, 39 functional areas) —
kept as `rogo-per-folder` — and `rig` at `origin/develop` `af59c2e3` (367 files, 20 policy files,
10 functional areas).

Recaptured 2026-10-12 (`_plans/domain-refactor/00-tooling.md`, 0.7.4): `rogo` from the switch to
the new functional-area list while it was still uncommitted — a tree object written from a scratch
index (`GIT_INDEX_FILE=<tmp> git read-tree HEAD && git add -A && git write-tree`), its files and
blobs read with `git ls-tree` / `git cat-file` the way `capture()` reads a commit, so
`source.json` names the tree and its parent instead of a commit (4766 files, 323 policy files, the
central list, 122 functional areas, no warnings or errors). Recapture it from the commit that
lands the switch with the script as usual.
