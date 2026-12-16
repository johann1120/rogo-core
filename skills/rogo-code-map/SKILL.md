---
name: rogo-code-map
description: "Drafts or refreshes a target repository's Rogo code map — the central list `_rogo/functional-area-list.yaml` defining its functional areas, and the per-folder `_rogo/policy.yaml` files pointing each folder at them with the rules for touching it — and loops on `pnpm code-map:lint` until it is clean. Runs inside the target repo."
when_to_use: "\"code map\", \"functional areas\", \"map this repo\", \"/rogo-code-map refresh\". Rogo reads the map to decide what an agent reads, how much process a change needs, and whether a change stayed in scope."
argument-hint: "[refresh]"
---

# Rogo code map — draft it, then hand it to a human

**Requires:** the rogo-mvp checkout `~/_source/shyfox/rogo/_repos/rogo-mvp` (`pnpm code-map:lint` lives there), `pnpm`.

You are running **inside a target repository**. Your job is to propose that repo's
code map. You do not commit it. The AI drafts, the human curates — a map nobody
reviewed is worse than no map, because everything downstream then trusts it.
This skill is where a repository's mappings are authored; Rogo has no screen for it.

Two modes:

- **`/rogo-code-map`** — the repo has no map. Draft the whole thing.
- **`/rogo-code-map refresh`** — the repo has a map. Re-run against the current
  code, report what drifted and what is now unclaimed, and propose the smallest
  edit that fixes it. Do not rewrite functional areas that are still right.

The lint runs from the rogo-mvp checkout, `~/_source/shyfox/rogo/_repos/rogo-mvp` (this works inside rogo-mvp itself too).

## Rules you do not break

- **Never** write a policy file inside `node_modules`, build output, or inside a
  `_rogo/` working folder (`_rogo/change-requests/` and friends).
- **Never** define a functional area anywhere but `_rogo/functional-area-list.yaml`.
  A folder policy carries no `name`, `purpose`, `features`, `parent` or
  `crossCutting` — once the list exists, each is a lint error.
- **Never** name anything but `shared` on the repo root.
- **Never** invent a capability that is not in the code.
- **Never** set `sensitivity`, `rigor`, `contractSurface` or `maturity` without
  evidence you can name.
- **Never** delete or reuse an id that change requests or documents may hold. Rename
  through `formerly` (below).
- **Never commit.** Leave the files in the working tree, uncommitted, and tell the
  human what you wrote. They commit.

## What a code map is

Two kinds of file. Full field reference: [schema.md](schema.md). Read it before
writing a file.

1. **`_rogo/functional-area-list.yaml`**, one file at the repository root — **what the
   code does for someone**. It defines every functional area: `id`, `name`,
   `purpose`, an optional `parent` (any depth), `crossCutting`, and `formerly` for
   old ids. Its `hubs:` lists shared hot files by exact path.
2. **`_rogo/policy.yaml`**, one per folder that has something to say — it **points**.
   `functionalAreas: [ids]` names the functional areas the folder belongs to (one or
   several, any level), and the labels set **the rules for touching it**:
   `sensitivity`, `rigor`, `maturity`, `contractSurface`, `risk`. Its location is its
   scope — there are no path patterns to write and none to get wrong. Where files of one
   folder belong to different functional areas, `files:` names them, by exact path
   relative to the folder:

   ```yaml
   functionalAreas: [work-tracking]      # the folder default
   risk: high                            # labels: the folder's, for every file
   files:
     order.ts: { functionalAreas: [work-orders] }
     list/:    { functionalAreas: [work-items] }
     list/special.ts: { functionalAreas: [billing] }   # most specific wins
   ```

What a folder does not say, it inherits from the nearest ancestor folder that does.

**Functional, not structural.** A functional area is something the system DOES for
someone — "Invoicing", "Login", "Search" — not where its files live. Nobody files a
request about "the API layer". If your names read like a directory listing, you have
mapped the folders, not the functionality, and the whole thing is useless to a
requester.

## What the map decides: which work may run side by side

This is the map's most consequential job. Rogo's Dispatcher uses functional areas to
decide whether two change requests conflict, and holds or pauses the later one when
they do. Get the hierarchy and the pointers wrong and work either collides in merge
conflicts or queues behind work it never touches.

**Which ids a change request holds.** Three sets, all of them hold:

- **declared** — the intake picks the most specific functional area the request
  supports, at any depth (`primary`, plus `touched` ones; the designs and the developer
  add more). A new area not yet in the map holds as its parent.
- **designed** — where the detailed design lands.
- **changed** — once code is committed: the ids every changed file **resolves to**
  through the folder policies and `files:` entries. A file in a folder pointed at
  `invoicing` holds `invoicing`, whatever child the request declared.

**When two ids meet.** Same id, or one is an ancestor of the other. Siblings never
meet. Meeting is read from the list's tree alone — but the *changed* ids come from
where the code is pointed, so the pointers decide as much as the tree.

**What a meet does.** At start, the later change request is held (or warned, with the
Dispatcher's switch off) until the other merges or a person runs `allow_together`. Mid-run,
when two implementing change requests come to meet — a new commit, a new `touched`
entry — the later-started one is paused. An `allow_together` lapses when either side's
declared ids change or they come to meet somewhere new.

**What never holds:** anything `crossCutting` or **under** a cross-cutting area (so
everything pointed at `shared`), a change reached only through a `hubs` file, and
unclaimed files. These are deliberately conflict-blind: real conflicts there are never
held.

So, when you draw the map:

1. **A child holds apart from its siblings only once its code is pointed at it.** Two
   requests on `sending-an-invoice` and `invoice-pdf` (siblings under `invoicing`) start
   side by side — but if both children's code sits in a folder pointed at `invoicing`,
   their first commits both resolve to `invoicing`, which meets both, and the later one
   is paused. Worse, neither child is a changed id, so the final review sends each back
   (`functional_area_listed_unused`) unless the entry says why. Where children change
   independently, give each its code: its own folder policy or a `files:` entry. A child
   with no code of its own is right only while its code genuinely cannot be told apart
   from its parent's — and then it buys no parallelism.
2. **Point code at the most specific id that owns it, never at a parent for
   convenience.** A folder pointed at `billing` makes every change there `billing`-wide:
   it meets every descendant and holds all work under `billing`.
3. **A folder pointed at several ids** makes each change there count in all of them —
   it widens holds. Use it where the code truly serves both, not as a hedge.
4. **`shared`, cross-cutting areas and hubs are escape hatches from conflict detection.**
   Point at `shared` only code that is genuinely shared and rarely conflicts (primitives,
   wire schemas, fixtures). Never parent a real functional area under a cross-cutting
   one — it will never hold. A hub is for a file many areas touch in one line each (a
   router mount, a barrel), not for a busy module.
5. **Unclaimed code holds nothing.** Coverage gaps are missed conflicts, not just lint
   noise.
6. **An invalid map stops every auto-start** in the repository. Hierarchy errors are
   outages, not tidiness.
7. **Depth is free.** Nothing limits the levels. Go deeper wherever a requester names a
   capability on its own **and** its code can be pointed at it; stop where it cannot.
8. **Renames go through `formerly`.** A former id resolves to every entry naming it, so
   a split still meets through all its parts; an id that is neither current nor former
   only meets the identical string, and a draft declaring one is not auto-started.

## How the compiler reads it — the rules you are writing against

These are what the compiler actually does. Write to them, not to what seems reasonable.

- **The list defines; folders point.** Every id a folder names must be a current id
  on the list (not a `formerly` one), and every `parent` must be on the list. An
  unknown id, an unknown parent, a duplicate id, a parent cycle or a key the list does
  not know is an **error** — the map is invalid, not quietly repaired.
- **A folder naming nothing inherits its parent folder's functional areas.** A folder
  naming its own carries those instead of what it would inherit. So set a folder only
  where it differs from its parent.
- **`coversSubfolders: false` stops the inheritance.** The folder's functional areas
  cover only the files directly in it; each subfolder names its own or is unclaimed.
  Labels still inherit.
- **A folder may carry several functional areas, at different levels.** Every file in
  it belongs to all of them.
- **`files:` overrides the functional areas per file, never the labels.** A key is a
  file or a subfolder under the policy's folder, relative to it — no leading `/`, no
  `..`, no pattern. The most specific key wins over the folder default; a deeper policy
  file wins over every key. An entry carries `functionalAreas` only. Central list only:
  the older format ignores `files:` with a warning.
- **Coverage runs down the hierarchy.** A functional area covers its own folders plus
  the folders of every functional area below it. One with no folders and nothing below
  it reads its nearest ancestor's files — so a specific capability can be its own
  functional area before its code has a folder of its own.
- **Two functional areas meet when they are the same or one is inside the other.**
  Siblings do not. That is what decides whether two change requests overlap — a finer
  hierarchy lets more work run side by side **only where each child's code is pointed
  at the child** (see "What the map decides").
- **A folder policy's unknown key is dropped silently; a policy failing the schema is
  dropped whole**, floors and all (a warning only). A definition key in a folder policy
  is an error even when empty (`features: []`). Details: schema.md, top.
- **The root names `shared` and claims nothing with it** (its `files:` entries do
  claim). A source file governed only by the root's own policy is **unclaimed** — an error under the lint's source roots
  (step 5). Every source folder points at
  its own functional areas, or names `shared` because it is shared on purpose.
- **`sensitivity` and `rigor` are floors.** A nested folder may only make them
  stricter. Loosening is an **error** and the inherited value stands — otherwise a
  subfolder is a silent way out of a constraint someone set on purpose. A functional
  area's floor is the strictest over the folders it covers.
- **`maturity`, `contractSurface`, `risk` are overridable.** A nested folder may set
  any value.
- **`crossCutting: true`** marks a concern picked alongside a functional area, never
  instead of one. It never makes two change requests overlap.
- **`hubs`** are exact file paths of files many functional areas edit (a router
  mount, a composition root, an export barrel). A change reaching a functional area
  only through a hub never makes its change request overlap other work. A hub must be a
  file the repository tracks (not a directory, not `./x`, not ignored) or it is an error.
- `_rogo/` folders are never descended into; `.git`, `node_modules`, `.pnpm`,
  `dist`, `build`, `.next` are never walked, and `.gitignore` is honoured. A policy
  file in any of those compiles to nothing.

## The steps

### 1. Survey

Read, in this order, and stop when you can describe the product in a paragraph:

- **the base set's explanations**, when present — the docs root `_rogo/rogo.yaml` names
  (`documents.docsRoot`, default `_docs/architecture/`): `overview.md` for the product and its
  parts, `structure.md` for the domains, the layering and its coarse code map ("where is the
  thing that does X"). They say how the repo's own people cut the system; an area boundary that
  departs from them is a judgement call to report. Missing, they are `rogo-setup`'s to draft —
  not this skill's.
- the README, any agent guide (`CLAUDE.md`, `AGENTS.md`), any `docs/` or `_docs/` index
- the top-level directory layout
- `package.json` / `go.mod` / `pyproject.toml` / `Cargo.toml` — the workspace shape
- the routes, CLI commands, flows, entry points — this is where the capabilities are

**Never invent capability that is not in the code.** Every `purpose` must be
traceable to something you actually read.

### 2. Write the central list

`_rogo/functional-area-list.yaml`. The functional areas a change request would name,
in **requester language**:

- Start at the top: 5–15 functional areas at the level a change request usually names.
  Group them under a parent where several genuinely belong together (`billing` over
  `invoicing` and `payments`); a parent is a functional area like any other. This is
  the first level, not the map — step 6 takes every area down as far as its code allows.
- Below a functional area, add a child for each capability a requester names on its
  own and that changes independently of its siblings (`sending-an-invoice` under
  `invoicing`). These replace the older `features` lines. A child must be able to get
  its code pointed at it in step 3 (a folder or `files:` entries) to run apart from its
  siblings; one whose code cannot be told apart reads its parent's files, holds as the
  parent once code changes, and buys no parallelism — add it only if requesters really
  name it. Do not split for the sake of depth — a child nobody would file a request
  against is noise.
- Ask of each level: *would two people plausibly change these siblings in the same
  week?* That is where the tree must split and the code must be pointed apart.
- Add `shared` (`crossCutting: true`): the code every functional area uses.
- Mark `crossCutting: true` for any other concern that applies *alongside* a
  functional area — styling, accessibility, observability. If it has no code, it does
  not get an entry.
- `hubs:` only for files the repo shows are edited by many functional areas (`git log`
  on the file says so). Exact paths. Leave it out when there are none.

### 3. Point the folders

- Write `<dir>/_rogo/policy.yaml` with `functionalAreas: [<id>]` in the topmost folder
  that holds a functional area's code. Everything under it inherits.
- Where the same functional area's code lives in a second folder, point that folder at
  it too. "Invoicing" spanning `server/invoices/` and `web/invoices/` is the normal case.
- Point each child's code at the child — the deepest id that owns it. A subfolder
  that belongs to a child (or to something else) names it; one that belongs to its
  parent folder's functional areas gets no policy. A parent folder pointer is for code
  that genuinely serves every child (it holds against all of them).
- A few files of one folder that belong elsewhere — often a child's files inside its
  parent's folder — go under its `files:`; a subfolder with labels of its own gets its
  own policy instead.
- A folder that is shared on purpose — ports, wire schemas, UI primitives, test
  fixtures — names `shared`. Remember it never holds: busy code that two areas fight
  over is not `shared`, it belongs to an area.
- A folder holding loose shared files above real subfolders (a source root's boot
  files) names `shared` with `coversSubfolders: false`, so a new subfolder under it
  shows up as unclaimed instead of silently becoming `shared`.
- The root policy: `functionalAreas: [shared]`, the repo-wide defaults (`risk`,
  `maturity`), and a comment saying the root claims no code.

### 4. Set the rules — only where there is evidence

On each policy file, set a rule field **only where the code shows it**:

- `sensitivity: human-required | critical` — auth, payments, money movement,
  tenancy, key and secret handling, migrations, anything whose failure is not
  recoverable by a retry.
- `rigor: full` — a folder where a change without a full design has hurt before,
  or the repo's own docs say so. This floors the design depth for every change
  touching it.
- `contractSurface: true` — published packages, wire formats, public API types,
  anything a consumer outside the repo compiles against.
- `maturity: legacy | deprecated` — code the repo itself calls legacy, in a
  `legacy/`/`vendor/`/`v1/` tree, or marked deprecated in comments. `greenfield` for
  code the repo says is new and unsettled.
- `risk: high` — where a mistake does damage the repo's own docs or tests treat as
  serious.

A folder may carry rules and no functional area: it keeps what it inherits and
tightens the rules. For each rule you set, **name the evidence** in your report. "It
felt risky" is not evidence. A `sensitivity` floor with no evidence is a false
constraint that makes every future change slower for no reason.

Remember the floor rule: you cannot "reset" a subtree by writing a looser
`sensitivity` or `rigor` below a stricter one. It errors and the strict value stands.

### 5. Verify — and loop until clean

```
cd ~/_source/shyfox/rogo/_repos/rogo-mvp && pnpm code-map:lint <absolute-path-to-this-repo> --unclaimed
```

The output opens with a `Format:` line (central list or older format), lists the
functional areas (with their file counts and read cost), every policy folder and what
it resolves to, the unclaimed files, then the findings below, and ends with one summary
line per severity:

- **Errors — the map does not mean what it says.** With a central list: an id or
  `parent` not on the list, a duplicate id, a parent cycle, a definition left in a
  folder policy, a `files:` key that does not exist, that a deeper policy governs, or
  that names a path twice, a list that cannot be read, does not parse or is empty, an
  unclaimed source folder, a hub that is not a tracked file. In both formats: a
  loosened floor, `_rogo/` still covered by the repo's own tooling. **Fix every one.**
  A hierarchy error ends the output with "The map is INVALID" — nothing auto-starts in
  the repository until it is fixed. A source folder is unclaimed when its files
  are governed only by the root's policy, sit below a folder with
  `coversSubfolders: false`, sit under a policy that names nothing and inherits
  nothing, or no policy governs them. Only source roots count (a top-level `src`, `lib` or `app`, and
  `apps/*/{src,test,scripts,prisma}`, `packages/*/src`, `scripts`, `skills`,
  `harness-runtimes`, `docker`); for code outside them, read the `--unclaimed` list
  yourself — the lint will not fail on it.
- **Warnings — the map is stale or sloppy.** A policy file that would not parse or
  fails the schema — **treat it as an error**: the file is dropped whole and its floors
  with it. With a central list: a listed functional area that covers no code (no folder
  or `files:` entry, nothing under it, no ancestor with one; `crossCutting` entries
  exempt) — point a folder
  at it or place it under one that has — and a `formerly` id that is also a current
  id. In the older format: a joining folder carrying a definition, a `parent` naming
  no functional area or a cycle, `functionalAreas` or `files` in a folder policy
  (ignored without a list). Fix every one.
- **Advisories — printed, never failing.** Read cost: a functional area whose read
  set (spec and test files not counted — the exact list is in schema.md) is over 200k
  characters is too large to scope a change to. One over 20,000 files prints
  `(not measured)` and no advisory — treat that as the same finding, larger. Split it along a real functional seam — a child a requester would name —
  never along directories for their own sake. A data-dominated folder (generated code,
  fixtures, datasets) is better pointed at `shared` than dragged into a functional
  area. Step 6 works through every one of these. What remains over the line after it is
  a finding for the report, not a reason to invent functional areas.
- **Unclaimed** — read it. Every source folder listed needs a functional area or a
  deliberate `shared`.

Errors and warnings exit 1. Re-run until it prints `Map is clean.` ("nothing to lint"
means no map was found — not clean.)

Then check the map against conflicts, the way the Dispatcher will read it: for each
pair of sibling functional areas that people would change at the same time, confirm
their code resolves to the siblings themselves (the "Policy folders" section shows what
each folder resolves to), not to their shared parent. Every pair that does not is a
finding for the report.

### 6. Depth — go as specific as the code allows

A first map is almost always too shallow: a dozen functional areas that each read a large
slice of the repo. Depth is what lets Rogo point an agent at the right files and run work
side by side, so this step is a real pass over every area, not a glance. Work from the
step-5 lint output.

1. **List the candidates.** Every functional area that:
   - is over the read bound (the advisory), or a leaf whose read set is over ~100k
     characters;
   - has children while its own folders still hold their code — a folder the "Policy
     folders" section resolves to the parent whose files clearly belong to one child;
   - is pointed at by folders that serve visibly different things (a console screen, an
     engine, a test suite, all under one id).
2. **Size its code.** Per folder it owns, each subfolder's and each large file's size,
   tests excluded:

   ```
   git ls-files <dir> | grep -vE '\.(spec|test)\.|/test/|__fakes__' | xargs wc -c | sort -rn | head -20
   ```

   A big functional area is either deep folders (split with subfolder policies) or a few
   flat folders of big files (split with `files:`).
3. **Find the seams in what the code does, not in its layout.** Read the entry points of
   each big folder: routes, screens, commands, stages, handlers, registries, test suites
   by subject. Each capability a requester would name on its own (a screen, an endpoint
   family, a stage, a task, an engine, a suite by what it tests) is a child candidate. A
   child spans layers the way its parent does (its endpoint, its screen, its engine, its
   tests). Never split by layer.
4. **Point every child's code at it**: a subfolder policy, or `files:` entries for the
   files of a flat folder. Only what genuinely serves every child stays on the parent:
   the types they share, the composition file. Keep that as small as the code allows,
   because every change to it holds against all the children.
5. **Recurse.** Apply 1–4 to each new child. Stop where:
   - no requester would name the next level on its own;
   - the code cannot be told apart (one file serves every candidate);
   - the child would be a few files nobody changes apart from its siblings.

   Small is fine when it is named: a 2k-character domain a requester files against is a
   right leaf. Tiny and unnamed is noise.
6. **Tests go with what they test.** A test folder or a suite file is pointed at the
   functional area whose behaviour it covers, never left unclaimed and never `shared`.
   A change to a test then holds where its subject holds, even outside the lint's source
   roots.
7. **Lint again** (step 5) until clean.

The older format has no `files:` and no folderless children, so a flat folder cannot be
split in it. When this step finds splits that only the central list can express, write
what the older format can (subfolder splits) and open the report with the conversion and
the splits it would unlock. Converting is still the human's call (§"An older map").

What stays over the bound after this pass goes in the report with the reason no seam
exists. It is never a reason to invent functional areas.

### 7. Report

Five sections, in this order:

1. **A table** — functional area → parent → folder(s) (or "none — reads its parent's")
   → purpose → sensitivity/rigor.
2. **What is `shared`, and the hubs** — every folder pointed at `shared` and every hub,
   each with why.
3. **What runs side by side.** Which siblings can be worked on in parallel (their code
   is pointed apart), and which children hold as their parent because their code is
   not — with what it would take to split them.
4. **Depth.** Every step-6 candidate: what it was split into, with read sizes before and
   after, or why it stayed (no seam, one entangled file, nobody names the next level).
   Every area still over the bound is listed here.
5. **The judgement calls you made.** This is the only section a human really has
   to read, so it is the one you must not skip. Every boundary you were unsure about,
   every child you did or did not split out, every floor you set and the evidence for
   it, everything you pointed at `shared` or a hub rather than a functional area
   (each one is code whose conflicts Rogo will never hold).
6. **Against the explanation.** Where the map's areas and `structure.md`'s domains or code map
   disagree — a domain the map splits or merges, a path the explanation places elsewhere, a
   folder the explanation names that no longer exists — each disagreement, and which side the
   code bears out. The explanation is corrected by `/rogo-documents refresh` (its base-set step),
   not here: this skill writes only the map.

## Refresh mode

When a map exists:

1. Run the lint first. Its errors, warnings, advisories and unclaimed list are the
   drift report.
2. Re-survey only what changed: new top-level folders, new routes/flows/packages,
   folders the unclaimed list names — and `structure.md`, when present, for a domain or path
   that moved since; report a disagreement with it (step 7, item 6).
3. Propose the **smallest** edit: a new entry on the list for a new capability (and a
   pointer where its code lives), a pointer for code that moved, a parent fix. Leave
   functional areas that are still right alone. A functional area over the read bound,
   or a parent still holding a child's code, is not still right: run step 6 on it.
4. Renaming or splitting a functional area: give the new entry (each half, for a
   split) `formerly: [<old id>]` and drop the old entry, so everything that still holds
   the old id keeps resolving.
5. Never lower a floor in a refresh: a change request that does is refused at its
   commit (`map_amend_lowers_floor`), as is one that adds a lint error
   (`map_lint_new_findings`) — schema.md, "When Rogo edits the map".
6. Lint until clean. Report what drifted and what you changed, nothing else.

## An older map

A repository with no `_rogo/functional-area-list.yaml` but policy files that carry
`functionalArea` with `name`/`purpose`/`features` is on the **older format**: the
shallowest folder naming an id defines it, other folders naming it join it. It still
compiles exactly as before, and the lint names it in one advisory.

- **Refresh it in its own format** — the smallest edit, as above, defining a new
  functional area in the shallowest folder holding its code, and joining folders
  carrying only `functionalArea: <id>`. Say in the report that it is on the older
  format.
- Rogo keeps it in that format too: an approved map proposal in a repository with no
  central list writes the definition into the named folder's policy and never creates
  a list.
- **Convert it only when the human asks.** Converting is one change: write the list
  from the defining folders (id, name, purpose, parent, crossCutting; each `features`
  line becomes a child functional area only where a requester names it on its own),
  reduce every folder policy to its pointer and labels, keep every id, give the root
  `functionalAreas: [shared]`, point the source folders the root used to leave
  unclaimed, then lint until clean.
