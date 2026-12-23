# Rogo — Code Map

**Version**: 0.2
**Date**: October 10, 2026

---

## 1. What it is

A target repository describes itself under `_rogo/`, in two kinds of file:

- **one central list**, `_rogo/functional-area-list.yaml` at the repository root, that defines
  every functional area the repository has — a hierarchy of any depth;
- **`_rogo/policy.yaml` files**, one per folder that has something to say, that point the folder
  at the functional areas it belongs to and set the rules for touching it.

Rogo reads them to answer two questions about a change request:

1. **Which files should an agent be told to read?**
2. **After the commit, where did the change actually land?**

That is the whole feature. Everything below is how those two answers get produced.

The map is **committed to the target repo**. Not stored in Rogo's database, not generated at
runtime, not cached anywhere. It moves with a refactor in the same commit, shows up in the PR
diff, and survives a fresh clone. There is one place the code map lives.

---

## 2. The files

### The central list — `_rogo/functional-area-list.yaml`

One file, at the repository root. No other location is read. It is the only place a functional
area is defined: its id, name, purpose and place in the hierarchy.

```yaml
# _rogo/functional-area-list.yaml
functionalAreas:
  - id: shared
    name: Shared code
    purpose: Contracts and helpers every functional area uses — ports, wire schemas, UI primitives.
    crossCutting: true
  - id: billing
    name: Billing
    purpose: Charging customers and getting paid.
  - id: invoicing
    name: Invoices
    purpose: The invoice record and finding it.
    parent: billing
  - id: sending-an-invoice
    name: Sending an invoice to its client
    purpose: Emailing an issued invoice and recording that it went.
    parent: invoicing
    formerly: [invoice-delivery]
hubs:
  - src/server/routes.ts      # exact file paths, no patterns
```

| Field | Values | Means |
|---|---|---|
| `id` | kebab-case | The permanent handle. What a change request, a document and a decision name. |
| `name` | text | The human name, shown wherever the functional area is. |
| `purpose` | text | What the functional area is FOR, one or two sentences. |
| `parent` | an `id` on this list | The functional area this one is part of. Any depth. The tree is of what the system does, not of directories. |
| `crossCutting` | boolean, default `false` | A concern picked *alongside* a functional area, never instead of one — styling, accessibility, `shared`. Two change requests meeting only on a cross-cutting functional area are not an overlap. |
| `formerly` | list of ids | Ids this functional area used to have. An old id still held somewhere — a change request's classification, a document's `functionalAreas` — resolves to every entry that lists it, so a split lists the old id under each half. Nothing is rewritten. |

`hubs` lists **exact file paths** (no patterns) of shared hot files — a router mount, a
composition root, a barrel of exports — that many functional areas edit. A change that reaches a
functional area only through a hub file does not make that change request overlap other work.

**What a functional area is.** Something the system DOES for someone — "Login", "Invoicing",
"Search" — not where its files live. Nobody files a request about "the API layer". This is what a
requester picks at CR create and what the intake analyst classifies the request under.

**Depth is whatever fits.** A top-level grouping (`billing`), the functional areas inside it, and
below those the specific capabilities a requester names on their own (`sending-an-invoice`). A
functional area deep in the tree needs no folder of its own (§3, coverage).

### Folder policies — `_rogo/policy.yaml`

A policy file governs **the folder it sits in, and everything under it** — its location is the
scope, so there are no path patterns to write and none to get wrong. It only *points*: it names
functional areas from the central list and sets labels. It defines nothing.

```yaml
# apps/api/src/organization/core/identity/_rogo/policy.yaml
functionalAreas: [login]   # ids from the central list — any level, several allowed
sensitivity: critical      # may an agent merge a change here alone?
rigor: full                # minimum design depth for a change here
maturity: mature
contractSurface: false     # does changing this break consumers outside?
risk: high
```

- `functionalAreas: [ids]` — one or several, at any level. A single `functionalArea: <id>` is
  still accepted.
- A folder that names no functional area inherits its parent folder's (§3).
- `coversSubfolders: false` (default `true`) — the folder's functional areas apply to the files
  directly in it and pass down to no subfolder; each subfolder names its own or is unclaimed. For
  a folder that holds loose shared files (a source root naming `shared` for its boot files), so a
  new subfolder under it is caught as unclaimed instead of silently inheriting `shared`. Labels
  still inherit through it.
- `files:` — per-file functional areas, for a folder whose files belong to different ones. A key
  is a file or a subfolder under the policy's folder, at any depth, relative to it: no leading
  `/`, no `.`/`..`/empty segment, no pattern; a trailing `/` means nothing. Its entry carries
  `functionalAreas` only — every label is the folder's. The most specific key wins over the folder
  default; a deeper policy file wins over every key. Central list only: the older format ignores
  it with a warning.

  ```yaml
  functionalAreas: [work-tracking]      # the folder default
  risk: high                            # labels: the folder's, for every file
  files:
    order.ts: { functionalAreas: [work-orders] }
    list/:    { functionalAreas: [work-items] }
    list/special.ts: { functionalAreas: [billing] }   # most specific wins
  ```
- `name`, `purpose`, `features`, `parent` and `crossCutting` do not belong in a folder policy.
  Once the central list exists, each one left in a folder is a lint error.

The labels:

| Field | Values | Means |
|---|---|---|
| `sensitivity` | `normal` \| `human-required` \| `critical` | whether a change here may be merged by an agent alone |
| `rigor` | `minimal` \| `full` | minimum design depth before code is written |
| `maturity` | `greenfield` \| `mature` \| `legacy` \| `deprecated` | which rules apply, and how hard |
| `contractSurface` | boolean | code whose change breaks consumers outside its functional area |
| `risk` | `low` \| `medium` \| `high` | how much damage a mistake here does |

The set is deliberately small. Adding a sixth label means showing the existing five cannot carry
it.

### The root

```yaml
# _rogo/policy.yaml
functionalAreas: [shared]
risk: low
maturity: mature
```

The root policy carries the repository's default labels and names `shared`, a cross-cutting
entry on the central list. Naming it at the root claims no code: a source file whose governing
policy is the root's own is **unclaimed** — a lint error under the source roots the lint reads
(§5, "The lint"). Folders that are shared on purpose
(ports, wire schemas, UI primitives, test fixtures) name `shared` in their own policy.

### The older format — definitions in folder policies

A repository with **no** central list is read the way every map was read before it existed, and
compiles exactly as it always did:

- a folder policy carries `functionalArea` together with `name`, `purpose`, `features`, `parent`
  and `crossCutting`;
- the shallowest folder naming an id (then the alphabetically first at equal depth) **defines**
  it; every other folder naming it **joins** it, and a joining folder's own definition fields are
  ignored with a warning;
- `features` — free-text capability lines — exist only here. They still compile and still reach
  prompts. In the current format, functional areas below a parent replace them;
- the root names no functional area.

The lint prints one advisory naming the older format. Customer repositories may stay on it; Rogo
does not convert them. Converting is writing the central list from the defining folders and
reducing every folder policy to its pointer and labels, in one change.

---

## 3. Inheritance and coverage

Labels inherit down the **directory tree**, from the nearest ancestor folder that declares a
value. A folder with no policy file of its own inherits its parent's entirely.

- `sensitivity` and `rigor` are **floors**: a nested folder may only make them stricter. Lowering
  one is a lint error and the inherited value stands — otherwise a subfolder is a silent way out
  of a constraint someone set on purpose.
- `maturity`, `contractSurface` and `risk` are **overridable**: a nested folder may set any value.

Functional areas inherit the same way: a folder that names none carries its parent folder's; a
folder that names its own carries those instead. A folder with `coversSubfolders: false` passes
its functional areas to no subfolder: below it, a folder names its own or is unclaimed. A file
matching a `files:` key takes that entry's functional areas instead of its folder's (the longest
key wins; `coversSubfolders: false` does not stop an entry reaching deeper), and a deeper policy
naming none under a `files:` subfolder inherits that entry's.

**Coverage** — the files a functional area governs:

- its own folders: every folder that names it, and what under them names nothing else (only the
  folder's own files where it sets `coversSubfolders: false`);
- the files a `files:` entry gives it — that folder counts as one of its folders, with its
  labels;
- plus the folders of every functional area below it — a parent covers its children's code;
- a functional area with no folders of its own and none below it reads its nearest ancestor's
  files;
- its floors are the strictest `sensitivity` and `rigor` over the folders it covers, or its
  nearest ancestor's when it covers none.

**Meeting.** Two functional areas meet when they are the same, or one is inside the other at any
depth. Two siblings under one parent do not meet. Declared, changed and in-scope functional areas
are compared that way.

---

## 4. How a change request uses it

```
  intake                       the CR's functional area list, revision 1:
                               a `primary` + any `touched`, each `existing`
                               or `new` (a proposal)
          │
          ▼
  high-level / detailed design the list completed and refined — each new
                               functional area defined, then placed in a folder
          │
          ▼
  plan                         each new functional area created in one phase
                               (`createsFunctionalAreas`)
          │
          ▼
  read scope                   the files the list's functional areas cover →
                               the file list an activity is told to read
          │
          ▼
  the coder works              freely; writes the phase's new functional areas
                               with `write_functional_area`, records a forced
                               reach with `add_touched_functional_area`
          │
          ▼
  commit                       a verdict, recorded; and the list against the
                               written map — the phase's findings fail the commit
          │
          ▼
  the completing submit        the developer's submit that completes the change is
                               refused over the before-PR findings
```

Every stage revises one list — the CR store document's `areaListRevisions` (`areaListRevised`),
one entry per revision, `metadata.areas` its projection — and every stage's gate refuses a list out of step
(`_plans/mvp-rework/15-functional-domain-gates.md`). The list's document is the CR's
`assessment/areas.md`; a person edits it on the CR page (`PATCH /areas`) or through `set_areas`. A
change request from before the list keeps the intake's areas and promotion on approval.

### Read scope — advisory, and wide

Delivered as **paths in the prompt**. The agent may read anything else and nothing stops it.

Enforcing reads would break understanding — you cannot judge a change to a functional area
without reading its callers — and buys nothing, because an agent that needs a file will find it.
What read scope is actually for is **naming the file set in advance**: open-ended "here is a
repo, do the thing" is the shape that fails; the same work with the files named up front is the
shape that succeeds.

- An activity opts in by declaring a `read_scope` context requirement. Its directory prefix
  **narrows** the functional areas' scope rather than replacing it (`.` is the whole scope);
  several prefixes union. Design triage declares it — the first step that has the CR's functional
  areas. The intake cannot: it is the step that classifies them, so it is handed the code map's
  functional area list in its fact sheet instead.
- The repo listing honours **`.gitignore`** — the walk lists what the repo would track, so build
  caches, editor scratch and local worktree copies are neither reported as unclaimed code nor put
  in a CR's read scope. An ignored directory is pruned, which is git's own rule: a negation cannot
  re-include a file under an excluded parent. A repo with no `.gitignore` walks as it always did.
- Build output (`dist/`, `node_modules/`, lockfiles) is pruned on top of that.
- A CR with **no classification** gets the whole repo, flagged `unscoped`. "Read nothing" is a
  worse answer than "read everything" when the functional area is unknown.
- Capped at 2000 paths. A functional area bigger than that is a code-map defect, and the lint
  says so.

The same resolver serves both hosts — the headless Temporal activity and the interactive browser
session — so an interactive run and a headless run of the same activity see the same repository.

### The scope verdict — computed and recorded; the functional area list's rules refuse

At commit, the changed paths are compared against the change request's functional areas.

The **verdict** itself blocks nothing: it is a fact, computed the same way it always was.

- A fence on `Write`/`Edit` was never containment anyway: `Bash` is in the developer tool set, so
  `sed -i`, `git apply` and a generated script walk straight around it. Reading the **result**
  covers all of them with one function.

**R5.5 is reversed for a change request with a functional area list.** "An out-of-scope change is
frequently correct — a shared type, a caller, a test" stays true, so the list carries it: the
coder records such a reach as a `touched` entry with its reason (`add_touched_functional_area`),
and the developer gate names a reach the list does not cover while the coder can still act
(`functional_area_reach_unlisted`). What is refused is a change the list does not cover at all:
the phase commit records `functional_area_off_list` over the whole CR's code (Rogo's records,
lockfiles and `_rogo/` aside; a central map's root-default file counts as the root policy's
functional area), and the developer's submit that completes the change (the plan's last phase, or
a fix at the merge gate) is refused while it stands — with
`new_functional_area_not_created`, `functional_area_listed_unused` (an entry no changed code file
or own folder policy lands in and no `unusedReason` explains) and `map_lint_new_findings`.
For `functional_area_listed_unused` alone, a changed `<dir>/_rogo/policy.yaml` counts toward that exact folder's
default areas; a deleted policy uses its exact base entry. Parent defaults and per-file areas
do not count for that edit. The other rules keep their code-only view. At each phase commit,
`planned_functional_area_missing`, `map_lint_new_findings` and `map_amend_lowers_floor` fail the
step (`functional-area-check.ts`).

The verdict travels to the reviewer as evidence and shows on the commit step's card in the CR
detail view. A CR that never ran intake records `unclassified` — not a pass, not a failure; the
reviewer is told the check could not run and why. It never falls back to the requester's guess at
CR create.

---

## 5. Authoring a map

Nobody hand-writes one for an existing repo. Claude Code drafts it, a human curates. Mappings are
repository files, authored with `/rogo-code-map`; Rogo has no screen that edits a map.

```bash
# the rogo-* skills are global, in ~/.claude/skills/ (rogo-setup, rogo-code-map, rogo-documents)
export ROGO_REPO=/path/to/rogo-mvp    # the skills run the lint from here
cd <repo-path> && claude              # then: /rogo-setup  (or /rogo-code-map, /rogo-code-map refresh)
pnpm code-map:lint <repo-path> --unclaimed    # verify, from the Rogo repo
```

The skill surveys the repo, writes the central list — functional areas in requester language,
grouped under a parent where they belong together — then points each folder at its functional
areas, sets labels only where there is evidence in the code, runs the lint until clean, and
reports the judgement calls it made. It leaves everything uncommitted — the map is a proposal.

### Product-originated functional areas

Product areas organize a product's work and content. Repository functional areas govern code;
their identities remain in this central list. Product records explicit participating repositories
and mappings `(repositoryId, functionalAreaId)`, never matching labels or silently publishing to
all repositories. The customer setting `PRODUCT_AREA_SYNC_DEPTH` is a positive integer, default 1:
roots count as level 1, and every product area through N has a published mapping with the same
parent structure in its selected repository. Raising N previews/refuses newly enforced gaps.

At N=1, adding a Payments product root can create and publish its Payments functional area with
its purpose in the same action, or reuse an existing selection. Deeper creation suggests published
areas, preferably below the nearest mapped ancestor, and permits a custom product-only area.
Optional deeper alignment preserves identity/content. Product mapping does not replace a work
item's functional-area classification or execution project.

`AreaSynchronizationService` reads work-tracking's `RepositoryFunctionalAreas` and publishes through
governance's narrow `FunctionalAreaPublication`. Its Git adapter reuses `promote-map.ts`, validates
the complete candidate, preserves unrelated entries/comments, and publishes a commit based on the
fresh default-branch SHA without force pushing. Origin/render/checkout and ref concurrency fences
retry against fresh state. A successful publication is read back from the published map; rendered
YAML and cache entries are insufficient. Durable Product commands keep publication failures visible
and retryable, without inventing mapping revisions.

Published refresh completion is emitted after revision CAS/cache replacement, including webhook,
timer and unchanged refreshes. Product reconciliation reflects additions and mapped labels/parents
through N; startup catch-up/retry handles missed notifications. A missing definition exposes a
conflict and retains product content. Runtime reconciliation requires the customer's verified
area-model activation; the offline converter uses only its digest-scoped converted capability.

### New functional areas — the coder writes them

A new or amended functional area is an entry of the change request's functional area list: intake
may propose one, the high-level design defines it, the detailed design places it in a folder and
lists its map files, and the plan names the phase that creates it (`createsFunctionalAreas`). In
that phase the coder calls `write_functional_area`, which writes it on the CR branch with the
map's one writer (`code-map-driven-governance/promote-map.ts`): the functional area into the
central list, and — where the entry names a folder — a `_rogo/policy.yaml` there that only points
at it. It rides the same commits as the code it describes. An entry places a folder, never a
file: `files:` entries are written by hand, and every patch keeps them.

In a repository on the older format (no central list), the writer puts the definition into the
named folder's own policy file, as it always did. On a repository with no map at all, the first
functional area starts a central list in the current format, with its folder's pointer policy.

A change request from before the list keeps the old way: when its design review approves, Rogo
writes the design's `mapProposal` (or, for a design it ran since, its list's new entries) on the
branch (`on-approval.ts`).

### The lint

`pnpm code-map:lint [path] [--unclaimed]` prints, in order:

- `Format:` — `central list`, or `older format, no central list`;
- the functional areas in tree order, indented by depth, each with its `depth`, `parent`, `dirs`
  (`none` for a folderless one), `cross-cutting` and `formerly` where set, its labels (with a
  central list, the strictest over what it covers) and its read set's file count and size;
- every policy folder, the functional areas it resolves to, `coversSubfolders=false` where set,
  and its labels; under it, one indented line per `files:` entry and its functional areas (a
  functional area's line carries `files=` where an entry names it);
- with `--unclaimed`, the unclaimed files grouped by directory;
- the findings: advisories, then warnings, then errors;
- one summary line per severity — `N error(s).`, `N warning(s).`, `N advisory(ies) — never
  failing.` — and `Map is clean.` when there is no error and no warning.

Exit 1 on any error or warning.

Read cost is measured over the functional area's **read scope** — what an activity is actually
pointed at — **minus spec and test files** (`*.spec.*`, `*.test.*`, `test/`, `__fakes__/`): the
developer writes tests, but they are not what a change has to understand first. A parent's read
cost is its coverage, its descendants' folders included.

The findings:

- **Errors** — the map does not mean what it says: a loosened floor; a `_rogo/` folder the repo's
  own formatter or linter still covers. Once a central list exists, also: a folder naming an id
  that is not on the list (a `formerly` id included — folders name current ids), a `parent` that
  is not on the list, a duplicate id, a parent cycle, a definition left in a folder policy, a
  `files:` entry naming an unknown or `formerly` id, a path that does not exist, a path a deeper
  policy governs (it would never apply) or one path twice, an
  unclaimed source folder, a hub path that does not exist or is a pattern, and a list that does
  not parse or carries an unknown key. A source folder is unclaimed when its files are governed
  only by the root's policy, sit below a folder with `coversSubfolders: false`, or sit under a
  policy that names no functional area and inherits none. Only source roots count — a top-level
  `src`, `lib` or `app`, and Rogo's own `apps/*/{src,test,scripts,prisma}`, `packages/*/src`,
  `scripts`, `skills`, `harness-runtimes`, `docker`; a file outside them gets no unclaimed-source
  error, and `--unclaimed` still lists it. Of these errors, the ones that break the hierarchy — the
  list, a duplicate id, an unknown parent, a cycle, an unknown id in a folder or a `files:` entry,
  a definition in a folder — make the map **invalid**. It is never silently repaired: a bad parent is still shown
  at the top level, but the error stands until it is fixed.
- **Warnings** — the map is stale or sloppy: a policy file that cannot be read, is not valid
  YAML or fails the schema. With a central list, also: a listed functional area that covers no code — no folder
  names it, nothing is under it, and nothing above it has a folder (cross-cutting entries are
  exempt) — and a `formerly` id that is also a current id. In the older format: a joining folder
  redefining a functional area, a `parent` naming none or a parent cycle (demoted to top level),
  and `functionalAreas` or `files` in a folder policy (read only with a central list, so ignored).
- **Advisories** — printed, never failing: a functional area whose read cost is over the bound
  (~200k characters), and a repository on the older format.

Exit 1 on an error or a warning; an advisory never fails the lint. A malformed file is always a
reported finding, never a thrown error — a broken map file must not take an assessment down. Nor
does it make the map go away: a repository has **no code map** — the one permissive state, where
any id goes — only when it has no central list and no policy file with anything in it. A list
that does not parse, or policy files that all fail to read or parse, leave a map that knows no
ids.

---

## 6. Where the code is

| | |
|---|---|
| `packages/api-schemas/src/governance/area-map.ts` | the central list's and the folder policy's schemas, the compiled index, `ResolvedLabels` |
| `apps/api/src/governance/core/code-map-driven-governance/area-map.ts` | walks a repo, reads the central list and every policy file into one index — either format |
| `…/hierarchy.ts` | the one traversal: ancestors, descendants, meeting, `formerly` ids, coverage and its floors |
| `…/labels.ts` | `resolveLabels`, `filesForAreas`, `unclaimedFiles`, `governingPolicy`, `claimedBy` (a file's `files:` entry, else its folder default) |
| `…/read-scope.ts`, `…/cr-read-scope.ts` | the file list an activity is told to read |
| `…/containment.ts` | the scope verdict |
| `…/functional-area-check.ts` | the CR functional area list against the written map: the phase's findings and the before-PR ones (`offListPaths` shared with the developer gate) |
| `apps/api/src/change-requests/core/domain/functional-area-list.ts` | the list's one writer, its reader (`crFunctionalAreasOf`), its map files and its document |
| `…/promote-map.ts`, `…/on-approval.ts`, `…/yaml-edit.ts` | the map's one writer — the coder's `write_functional_area` (`developer/functional-areas.ts`) and, for a change request from before the list, promotion on approval; `yaml-edit.ts` splices edits into the existing list and policy text so unrelated entries, comments and folding stay byte for byte |
| `…/brief.ts` | `areaListLines`: the analyst's list of functional areas (the hierarchy, indented); `renderAreaMapSection`: the brief an architect reads |
| `apps/api/src/governance/core/code-map-driven-governance/lint.ts` | the lint's findings (errors, warnings, advisories), the source roots, the exit code and the listing it prints |
| `apps/api/scripts/code-map-lint.ts` | the lint: compiles, measures, prints |
| `apps/web/src/change-requests/components/cr-detail/ScopePanel.tsx` | the verdict on the CR card |
| `skills/rogo-code-map/` | the authoring skill + full yaml reference — personal via a wrapper in `~/.claude/skills/rogo-code-map/` |

Everything under `governance/core/code-map-driven-governance/` is **pure and sync** — it takes a
compiled index and a path list, never the filesystem. That is what lets the verdict run inside an
existing Temporal activity with no new workflow call.

---

## 7. Not built

Honest state, so nobody assumes more than is there.

The file format above is what the code reads: the central list
`_rogo/functional-area-list.yaml` and per-folder `_rogo/policy.yaml` files, no `paths` — or, with
no central list, the older format. A per-functional-area `functional-areas.yaml` (one file per
functional area, which the compiler read until 2026-08-31) is **not read at all**. It is not the
central list: the central list has a different name on purpose, and it is read. The skill's schema reference (`skills/rogo-code-map/schema.md`) mirrors
the schemas.

Missing:

- **Overlapping work is no longer only reported: it waits.** A change request whose declared
  functional areas meet those of started work waits for it unless a permission lets it run
  beside it — decided in one place, `dispatch/core/overlap/hold.ts`, which the start admission
  (`dispatch/core/admission.ts`), the Dispatcher and the report all ask. A cross-cutting
  functional area never holds, and neither does a changed functional area reached only through
  hub files (`hubs`): those are report-only.
- **`sensitivity` is parsed, resolved, shown and defended — but nothing enforces it.** Writing
  `sensitivity: critical` puts it in front of the intake analyst (`brief.ts`) and makes the
  solution-design gate refuse a `mapProposal` that lowers it (`gate.ts`), which is what a FLOOR
  means. What it still does not do is stop anything at merge time: no agent is halted and no
  human is required because of it.
- **`maturity` and `contractSurface` DO have a consumer.** Together with `risk` they decide the
  L1 assurance-level discount: `discountEarned` grants it only for a functional area whose folders
  read `maturity: mature`, `risk: low` and no `contractSurface`
  (`change-requests/core/activities/design-triage/routing.ts`). A `maturity: deprecated` functional area therefore
  gets MORE design review, not less — which is how Rogo's own frozen functional areas are
  labelled.
- **`tags`** — nothing reads it.
- **Derived labels were removed.** `generated`, `deployUnit` and `volatility` were built as
  computed labels with a database cache, then deleted: the cache had no reader, `deployUnit` had
  no consumer, and the one useful behaviour — skip build output — is a list of patterns, not a
  label system. If a computed label is ever wanted, it belongs in `_rogo/` with the rest.
- **Cross-repo / solution-level scoping** — nothing here crosses a repo boundary.
