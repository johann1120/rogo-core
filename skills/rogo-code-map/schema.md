# The code map — field reference

**Contents:** the central list at a glance · a folder policy at a glance · Field by field ·
Inheritance and coverage · Shapes of folder policy · What the lint refuses · The older format

Two kinds of file, both validated by `pnpm code-map:lint`; the schemas are in rogo-mvp
`packages/api-schemas/src/governance/area-map.ts`. A key not listed here does not exist —
and how that shows differs by file:

- in the list, or in a `files:` entry, an unknown key is an error;
- **in a folder policy an unknown key is dropped silently** — `functionalarea: billing` (a
  typo) is no error and no warning; the folder just inherits. Spell every key from this page;
- a folder policy that **fails** the schema (a bad `files:` key, a label on a `files:` entry,
  `functionalAreas: []` in an entry) is only a warning, but the whole file is dropped — the
  folder inherits from its ancestor and **its own `sensitivity`/`rigor` floor is lost**;
- a definition key in a folder policy is an error by its **presence**, whatever its value:
  `features: []` or `crossCutting: false` there makes the map invalid.

- **`_rogo/functional-area-list.yaml`** — one file, at the repository root, no other location
  read. It **defines** every functional area: id, name, purpose, parent.
- **`_rogo/policy.yaml`** — one per folder that has something to say. It governs that folder and
  everything under it, and only **points**: which functional areas the folder belongs to, and the
  rules for touching it.

## The central list

```yaml
# _rogo/functional-area-list.yaml
functionalAreas:
  - id: shared                # kebab-case, unique on the list
    name: Shared code         # the human name
    purpose: >                # what this functional area is FOR, one or two sentences
      Contracts and helpers every functional area uses.
    crossCutting: true        # applies ALONGSIDE a functional area — default false
  - id: billing
    name: Billing
    purpose: Charging customers and getting paid.
  - id: invoicing
    name: Invoices
    purpose: The invoice record and finding it.
    parent: billing           # optional — an id on this list. A tree of capabilities,
                              # not of directories. Any depth.
  - id: sending-an-invoice
    name: Sending an invoice to its client
    purpose: Emailing an issued invoice and recording that it went.
    parent: invoicing         # a functional area with no folder of its own is fine
    formerly: [invoice-delivery]   # optional — ids it used to have
hubs:                         # optional — exact file paths, no patterns
  - src/server/routes.ts
```

## A folder policy

```yaml
# src/server/invoices/_rogo/policy.yaml
# ── which functional areas this folder belongs to ─────────────────────────
functionalAreas: [invoicing]   # ids from the central list, any level, several allowed
                               # (a single `functionalArea: invoicing` is still accepted)
coversSubfolders: true         # default true. false = these functional areas cover only
                               # the files directly in this folder; no subfolder inherits them
files:                         # optional — per-file functional areas; keys relative to this folder
  send.ts: { functionalAreas: [sending-an-invoice] }   # one file
  pdf/:    { functionalAreas: [invoice-pdf] }          # everything under a subfolder

# ── the rules for touching this code ──────────────────────────────────────
sensitivity: normal         # normal | human-required | critical      FLOOR
rigor: minimal              # minimal | full                          FLOOR
maturity: mature            # greenfield | mature | legacy | deprecated  overridable
contractSurface: false      # true = a change here breaks consumers outside  overridable
risk: low                   # low | medium | high                     overridable
```

**Every field of a folder policy is optional.** A folder may name only its functional areas,
only its rules, or both. What it does not say, it inherits from the nearest ancestor folder that
does.

## Field by field

### `_rogo/functional-area-list.yaml`

| Field | Type | Means |
|---|---|---|
| `functionalAreas[].id` | kebab-case, ≤64, unique | Something the system DOES for someone. What a requester picks at CR create, what the intake analyst classifies against, what documents and decisions bind to. Permanent: rename through `formerly`. |
| `functionalAreas[].name` | ≤120 | Human name. |
| `functionalAreas[].purpose` | ≤500 | What the functional area is for. |
| `functionalAreas[].parent` | an id on the list | Functional parent. Any depth. Unknown id or a cycle → **error**. |
| `functionalAreas[].crossCutting` | bool, default `false` | A concern picked alongside a functional area, never instead of one (styling, accessibility, `shared`). Never makes two change requests overlap. |
| `functionalAreas[].formerly` | list of ids | Ids it used to have. An old id held anywhere resolves to every entry listing it — a split lists the old id under each half. |
| `hubs` | list of exact file paths | Shared hot files many functional areas edit (a router mount, a composition root, an export barrel). A change reaching a functional area only through one never makes its change request overlap other work. A path that does not exist → **error**. |

### `_rogo/policy.yaml`

| Field | Type | Means |
|---|---|---|
| `functionalAreas` | list of ids from the central list | The functional areas this folder belongs to, at any level. Current ids only — never a `formerly` one. Replaces what it would inherit. |
| `functionalArea` | one id | The same, for one functional area. Still accepted. |
| `files` | map: path → `{ functionalAreas: [ids] }` | Per-file functional areas, for a folder whose files belong to different ones. A key is a file or a subfolder under this folder, at any depth, relative to it (`order.ts`, `list/`, `list/special.ts`): no leading `/`, no `.`, `..` or empty segment, no pattern; a trailing `/` means nothing. The entry replaces the folder's functional areas for that file or everything under that subfolder; the most specific key wins. Only `functionalAreas` — every label is the folder's. Central list only. |
| `coversSubfolders` | bool, default `true` | `false`: the folder's functional areas apply to the files directly in it and pass down to no subfolder — each subfolder names its own or is unclaimed. Labels still inherit. For a folder of loose shared files, so a new subfolder is caught as unclaimed instead of silently inheriting `shared`. |
| `sensitivity` | `normal` `human-required` `critical` | Whether a change here may be merged by an agent alone. **Floor.** |
| `rigor` | `minimal` `full` | Minimum design depth for any change touching this folder. **Floor.** No `none` — declaring no floor is no floor. |
| `maturity` | `greenfield` `mature` `legacy` `deprecated` | Which rules apply, and how hard. Overridable. |
| `contractSurface` | bool | Code whose change breaks consumers outside its functional area. Overridable. |
| `risk` | `low` `medium` `high` | How much damage a mistake here does. Describes the code; `rigor` binds the process. Overridable. |

`name`, `purpose`, `features`, `parent`, `crossCutting` in a folder policy are definitions in the
wrong place — a lint **error** once the central list exists. There is no `features` field in the
current format: a capability a requester names on its own is a functional area below its parent.

## Inheritance and coverage

Down the **directory tree**, from the nearest ancestor folder that has a policy file. A folder
with no policy file of its own inherits its parent's entirely.

- **Floors** (`sensitivity`, `rigor`): a nested folder may only make them stricter. Lowering one
  is a lint **error** and the inherited value stands.
- **Overridable** (`maturity`, `contractSurface`, `risk`): a nested folder may set any value.
- **Functional areas**: a folder naming none carries its parent folder's; a folder naming its own
  carries those instead. Below a folder with `coversSubfolders: false`, nothing inherits its
  functional areas: a subfolder names its own or is unclaimed.
- **`files:`**: a file matching a key takes that entry's functional areas instead of the folder's;
  the longest key wins. A deeper policy file wins over every key — name the file there. A
  subfolder policy naming nothing under a `files:` subfolder inherits that entry's functional
  areas. `coversSubfolders: false` does not stop an entry reaching deeper.

Defaults when nothing in the ancestry says: `sensitivity: normal`, `contractSurface: false`;
`rigor`, `maturity`, `risk` unset (null).

**Coverage.** A functional area covers its own folders plus the folders of every functional area
below it. A folder giving it only to some files (`files:`) is one of its folders, with that
folder's labels. One with no folders and nothing below it reads its nearest ancestor's files. Its floors
are the strictest over the folders it covers (its nearest ancestor's when it covers none). Two
functional areas **meet** when they are the same or one is inside the other; siblings do not.

## Shapes of folder policy

**A folder that belongs somewhere** — the usual file:

```yaml
functionalAreas: [invoicing]
sensitivity: human-required
```

**A folder serving several functional areas**, at any level:

```yaml
functionalAreas: [sending-an-invoice, notifications]
```

**A folder that is shared on purpose** (ports, wire schemas, UI primitives, test fixtures):

```yaml
functionalAreas: [shared]
```

**A folder of loose shared files above real subfolders** (a source root's boot files) — its
files are `shared`, its subfolders must say what they are:

```yaml
functionalAreas: [shared]
coversSubfolders: false
```

**A folder whose files belong to different functional areas** — a default, and the exceptions:

```yaml
functionalAreas: [work-tracking]
risk: high                                         # every file's, entries included
files:
  order.ts: { functionalAreas: [work-orders] }
  list/:    { functionalAreas: [work-items] }
  list/special.ts: { functionalAreas: [billing] }  # most specific wins
```

**A rules-only folder** — tightens a floor, keeps the functional areas it inherits:

```yaml
sensitivity: critical
```

**Repo root** — the defaults, and `shared`:

```yaml
# Repo-wide defaults. The root names only `shared`, and that claims no code: a
# source file governed by this file alone is unclaimed, a lint error. Every
# source folder points at its own functional areas, or names `shared` on purpose.
functionalAreas: [shared]
risk: low
maturity: mature
```

## What the lint refuses

Errors (exit 1):

- a floor looser than the inherited one;
- `_rogo/` still covered by the repo's own biome, prettier or eslint config;
- once the central list exists: a folder naming an id not on the list (a `formerly` id
  included — folders name current ids); a `parent` not on the list; a duplicate id; a parent
  cycle; a definition (`name`, `purpose`, `features`, `parent`, `crossCutting`) left in a
  folder policy; a `files:` entry naming an id not on the list (or a `formerly` one), a path
  that does not exist, a path a deeper policy governs, or one path twice (`list` and `list/`);
  an unclaimed source folder; a hub that is not a file the repository tracks (a directory, a
  `./x` path or a `.gitignore`d file fails) or is a pattern; a list that cannot be read, does
  not parse, is empty, or carries a key not listed here.
  Any hierarchy error (everything in this bullet but the unclaimed-source and hub errors) makes
  the map **invalid**; the lint ends with "The map is INVALID: nothing starts on its own
  against it." — the Dispatcher then auto-starts no change request in the repository.
  A source folder is unclaimed when its files are governed only by the root's policy, sit below
  a folder with `coversSubfolders: false`, sit under a policy that names no functional area
  and inherits none, or no policy governs them at all (no root policy). Errors are grouped per
  directory: `<dir>/: N source file(s) no functional area claims — <reason>`. A file the root
  names in its `files:` is claimed. Only source roots count: a top-level `src`, `lib` or `app`, and
  `apps/*/{src,test,scripts,prisma}`, `packages/*/src`, `scripts`, `skills`, `harness-runtimes`,
  `docker`. A file outside them gets no unclaimed-source error; `--unclaimed` still lists it.
  Never unclaimed: `.gitignore`d files, anything under `coverage/` or a never-walked folder,
  lockfiles, any `_rogo/` folder, the root `_adf/`.

In the older format the only errors are a loosened floor and the tooling check.

Warnings (exit 1):

- a policy file that cannot be read, is not valid YAML or fails the schema (a bad `files:` key,
  a label on a `files:` entry);
- with a central list: a listed functional area that covers no code — no folder or `files:`
  entry names it, nothing is under it, no ancestor has one (`crossCutting` entries are
  exempt); a `formerly` id that is also a current id;
- in the older format: a joining folder carrying `name`, `purpose` or non-empty `features`
  (its `parent`/`crossCutting` are ignored without a warning); a `parent` naming no functional
  area, or a parent cycle (demoted to top level); `functionalAreas` or `files` in a folder
  policy (read only with a central list, so ignored).

Advisories (printed, never failing): a functional area whose read set exceeds 200,000
characters; a repository still on the older format. Not counted in the read set: JS/TS files
(`.ts .tsx .mts .cts .js .jsx .mjs .cjs`) named `*.spec.*`, `*.test.*` or `*.e2e.*`, or under
`tests/` / `__tests__/`; `*_test.py|go|rb`, `test_*.py`, `*_spec.rb`; anything under `test/` or
`__fakes__/`. A non-script `x.spec.md` **is** counted. A read set over 20,000 files is not
measured at all (`N files (not measured)`) and gets no advisory — that size is itself the
finding.

`Map is clean.` → exit 0. No list and no policy file at all → "nothing to lint", exit 0, and
neither the tooling check nor `--unclaimed` runs — that is not a clean map.

The lint's only flag is `--unclaimed`; any other `--x` is ignored silently. Output order:
`Format:`, functional areas, policy folders, unclaimed (with the flag), Advisories, Warnings,
Errors, the summary lines.

Tooling check (both formats): only root configs are read. Accepted exclusions are `_rogo`,
`_rogo/`, `_rogo/**`, `_rogo/**/*`, each optionally prefixed `/` or `**/`. Prettier is checked
only where configured; a `biome.json(c)` that does not parse is itself an error.

`files:` keys: relative to the folder; no leading `/` or `./`, no `..`, `\`, `//`, empty or
`.` segments, surrounding whitespace, or `* ? [ {`; at most 500 characters. A refused key makes
the whole policy schema-invalid (dropped, above).

## When Rogo edits the map — the change-request gates

A change request that edits the map is held to it at its phase commit, against its merge base:

- `map_lint_new_findings` — any lint **error** the base did not have fails the commit (new
  warnings do not);
- `map_amend_lowers_floor` — any folder's `sensitivity`/`rigor` going down fails it, removing
  the field or lowering a root floor included (the lint alone allows that: it only compares a
  folder with its ancestors).

At the final review, every functional area the change request listed must be one its changed
code or a policy it edited **lands in** — the id a changed file resolves to, exactly — or the
entry carries an `unusedReason`; otherwise `functional_area_listed_unused` sends it back.

## The older format

A repository with no `_rogo/functional-area-list.yaml` is on the older format, and it still
compiles exactly as before: a folder policy carries `functionalArea` with `name`, `purpose`,
`features`, `parent` and `crossCutting`. The **shallowest** folder naming an id (then
alphabetical) **defines** it; every other folder naming it **joins** and carries only the id. The
root names no functional area. Refresh such a map in its own format; convert it only when the
human asks (`SKILL.md`, "An older map").
