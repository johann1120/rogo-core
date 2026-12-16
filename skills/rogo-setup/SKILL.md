---
name: rogo-setup
description: "Sets up, or re-checks, everything Rogo needs in a target repository — tooling exclusions, the architecture explanations in `_docs/architecture/` (drafted from the code and by asking the person), the code map, the control documents, and the health of its checks (its check:quick / check / check:all hold what Rogo runs on a change request, and that is green on the target branch on origin) — drafting what is missing on a first run and fixing only drift after; both Rogo lints must end clean. Runs inside the target repo."
when_to_use: "\"set up rogo\", \"rogo setup\", \"add the rogo stuff\", \"onboard this repo\", \"check the rogo files\"."
---

# Rogo setup — one command per repo, first time and every time after

**Done means:** both lints print clean, back to back, the checks are healthy or every gap is named
(step 6), and the step-9 report is written. Copy this
into your first reply and tick it as you go:

```
rogo-setup progress:
- [ ] Mode: first run or refresh
- [ ] _rogo/ excluded from the repo's own tooling
- [ ] Architecture explanations — the base set's `_docs` files drafted or checked; gaps the person could not fill named
- [ ] Code map — code-map:lint --unclaimed prints "Map is clean."
- [ ] Code map depth — every area over the read bound split or explained (rogo-code-map step 6)
- [ ] Documents — documents:lint prints "Catalog is clean."
- [ ] Base set filled (`base:` on each slot's `_rogo` document); SOLID baseline in shape; worth test and grooming applied (rogo-documents step 2)
- [ ] Checks — what Rogo runs is in the repo's `check`; three levels documented; green on origin's target branch (step 6)
- [ ] deploy.yaml reported
- [ ] Both lints clean, back to back
- [ ] Report
```

You are running **inside a target repository**. Your job is to make sure every
Rogo artifact — the architecture explanations in the docs root and everything under `_rogo/` —
exists, is current, and passes the lints. You draft;
the human curates and commits. You never commit.

## Rules you do not break

- **Never commit.** Files stay in the working tree. The human commits.
- **Never write `_rogo/deploy.yaml`.** Report it.
- **Never touch `_rogo/change-requests/` or `_rogo/decisions/`.**
- **Outside `_rogo/`, edit only the tooling exclusions of step 2, the base set's explanation
  files in the docs root (step 3), and — only once the person says yes — the check scripts and
  their documentation (step 6).** Never edit a test or the code to make a check green: name it.
- **Never invent an architecture fact.** An explanation states what the code shows or what the
  person told you; a gap neither fills stays a marked gap, reported.
- **Never skip a lint** or declare done while one is red.

## Precondition

The two lints live in the rogo-mvp checkout, `~/_source/shyfox/rogo/_repos/rogo-mvp`, and nowhere else:

```
cd ~/_source/shyfox/rogo/_repos/rogo-mvp && pnpm code-map:lint  <abs-path-to-this-repo> --unclaimed
cd ~/_source/shyfox/rogo/_repos/rogo-mvp && pnpm documents:lint <abs-path-to-this-repo>
```

Do not skip the lints.

## What "everything" is

Inside this repo, all under `_rogo/`:

| Artifact | Where | Skill that drafts it |
|---|---|---|
| Architecture explanations — the base set for people: overview, structure, quality goals, principles, crosscutting concepts, glossary | the docs root, `_docs/architecture/` by default (`documents.docsRoot` in `_rogo/rogo.yaml`): `overview.md`, `structure.md`, `quality-goals.md`, `principles.md`, `crosscutting.md`, `glossary.md` | this skill, step 3 |
| Code map — the functional areas, and which folder belongs to which, with the rules for touching it | `_rogo/functional-area-list.yaml` (the central list, defining every functional area) + `<dir>/_rogo/policy.yaml`, one per folder with something to say, pointing at ids; the root has the defaults and `shared` | `rogo-code-map` |
| Control documents — rules, standards, architecture, checklists, references | `_rogo/{rules,standards,architecture,checklists,docs}/*.md` | `rogo-documents` |
| Concern vocabulary additions (only if a document needs a concern the platform list lacks) | `_rogo/rogo.yaml` | `rogo-documents` |
| Preview-deploy config | `_rogo/deploy.yaml` | nobody — opt-in, see below |

Not yours: `_rogo/change-requests/` (Rogo writes it) and `_rogo/decisions/`
(accepted through the pipeline). Never touch either.

## Run

### 1. Detect state

- No `_rogo/` at all, or neither `_rogo/functional-area-list.yaml` nor any `policy.yaml`
  → **first run**.
- `_rogo/` exists with a central list, policy files and/or documents → **refresh run**.
  Policy files that define functional areas themselves and no central list mean the
  map is on the older format: `rogo-code-map` refreshes it in that format and does not
  convert it unless the human asks.
- Say which, in one line, before starting.

### 2. Keep this repo's own tooling off `_rogo/`

Rogo commits its step files into this repo — `_rogo/change-requests/**` (JSON,
NDJSON, Markdown), decisions, map proposals. A formatter or linter that covers
the whole tree judges them against this repo's style, and then Rogo's dev gate
and the PR's own CI both go red on files nobody here wrote (nexus-pipeline's
biome flagged 24 of them on its first CR). So exclude the whole folder, in the
configs that exist at the repo root — add nothing where a tool is not set up:

| Tool | Where | Add |
|---|---|---|
| biome 2 | `biome.json` / `biome.jsonc` → `files.includes` | `"!_rogo"` |
| biome 1 | same file → `files.ignore` | `"_rogo"` |
| prettier (any `.prettierrc*`, `prettier.config.*`, or a `prettier` key in package.json) | `.prettierignore` (create it if missing) | `_rogo/` |
| eslint flat config | `eslint.config.*` → a global `{ ignores: [...] }` block | `'_rogo/**'` |
| eslint legacy | `.eslintignore` | `_rogo/` |

The whole folder, not `_rogo/change-requests` — Rogo writes beyond it. Then read
this repo's `lint` and `format` scripts (package.json, Makefile, CI workflow) and
**name** any other formatter or linter they run over the tree (markdownlint,
yamllint, dprint, stylelint, ruff, …) in the report — do not edit those; the
operator decides.

`pnpm code-map:lint` refuses a repo whose biome, prettier or eslint config still
covers `_rogo/` (its "Tooling" section), so step 4 cannot go clean without this.
These config edits are the only files outside `_rogo/` this skill writes.

### 3. Architecture explanations — the base set's `_docs` files

The base set (rogo-mvp `skills/rogo-documents/schema.md`, "The base set"; `BASE_SLOTS` in
`packages/api-schemas/src/governance/documents.ts`) is every governed repo's minimum: an
explanation for people in the docs root, and the rules `rogo-documents` extracts from it into
`_rogo/`. The explanations come first, because the rules are derived from them.

- **Find them.** The docs root is `documents.docsRoot` in `_rogo/rogo.yaml`, default
  `_docs/architecture/`. A repo that already has an `ARCHITECTURE.md`, a `docs/architecture/` or
  ADRs: read them, and either point `docsRoot` at that folder (when its files can take the base
  names) or draft the base files from them — never a second, competing copy.
- **Draft each missing file from the code** — explanation only (what is, and why), no rule
  wording; where a rule exists, the file names the `_rogo` id that will hold it:
  - `overview.md` — what the system is, who uses it, the external systems, the containers or
    processes, the environments. From the README, compose and deploy files, env examples.
  - `structure.md` — the top-level layout and layering, the ports or module boundaries, the
    composition root, and a coarse code map ("where is the thing that does X"), every path
    checked to exist.
  - `quality-goals.md` — 3–5 quality goals as scenarios (stimulus → response → measure), each
    with its trade-off and the gate that measures it.
  - `principles.md` — the design principles: SOLID, DRY, one point of responsibility,
    functional core, KISS, YAGNI and edge validation — how this repo applies each, with a
    worked example from its code.
  - `crosscutting.md` — data and storage, errors and logging, security: one section each.
  - `glossary.md` — the words the code, tickets and docs use.
- **Ask the person what the code cannot say** — one question at a time, plainly: the system's
  purpose and users, its quality goals and the trade-offs it accepts, the constraints it works
  within (technology, platform, organisation), and any term whose meaning the code leaves
  open. Write their answer in; a question they leave unanswered stays a gap, marked
  `> Gap: <what is not known>` in the file and listed in the report.
- **Refresh run:** each base file present; every path, type and command it names still exists
  (`rg`, `ls`); a wrong fact corrected to the code; a missing file drafted as above. Nothing
  else is rewritten.

`documents:lint` reports a missing base file (a warning under `documents.baseSet: warn`, an
error under `required`); step 5's `rogo-documents` run then derives the `_rogo` rules from these
files and gives each slot its `base:` document.

### 4. Code map

- First run: invoke the `rogo-code-map` skill in draft mode.
- Refresh run: invoke it in refresh mode (`/rogo-code-map refresh`).

The code map comes **first**, always: the documents' `functionalAreas` field is
validated against the functional area ids the map defines (its central list, or on
the older format its defining folders). Documents written before the map lint
against nothing.

Do not move on until `pnpm code-map:lint … --unclaimed` prints `Map is clean.`

### 5. Control documents

- First run: invoke the `rogo-documents` skill in draft mode.
- Refresh run: invoke it in refresh mode (`/rogo-documents refresh`).

Do not move on until `pnpm documents:lint …` prints `Catalog is clean.`

### 6. Checks — the repo's own gate holds what Rogo runs, and it is green

Every change request starts with a **base check**: Rogo runs the developer's checks on the target
branch, and if one is red the change request stops (`base_red`) before any work, naming the failing
command and tests, until someone fixes the branch. Later its developer step runs the same checks
on the change, and `local_verification` runs the repository's required scripts. So a repo is healthy
only when its own gate finds every one of those issues first — before new work goes to a change
request. (nexus-pipeline: its `check` never ran `npm run test`, two tests were broken on
`feature/lloyds-develop`, and its CR-3 stopped at the base.)

1. **What Rogo runs here.** Read the repository's `verification` settings from the Rogo that
   governs it (its repository row: the `settings_read` / `cr_record` tools, or the operator).
   - `verification.commands` set → those commands.
   - otherwise → the install (when `node_modules` is missing or was installed from another
     lockfile), then the repository's own `check` script — the same one the end of a plan runs.
     Only a repository without `check` gets whichever of the root `lint`, `typecheck` and `test`
     scripts exist; that is a gap (step 2).
   - plus `verification.requiredScripts` → each named script's command, run in
     `local_verification`.
   Write the list down: these are the commands the rest of this step is about.
2. **The three levels.** The repo has `check:quick`, `check` and `check:all` (package.json scripts,
   or the Makefile / task-runner equivalents it already uses), with one meaning each:

   | Level | Holds | When |
   |---|---|---|
   | `check:quick` | lint, types, the unit tests | between phases of a plan |
   | `check` | `check:quick` plus everything else of step 1's list — every command Rogo runs here, required scripts included where they can run on a developer's machine — plus the repo's own other gates | once, at the end of a plan, before done or a push |
   | `check:all` | `check`, plus the slow suites nothing else runs | only when the operator asks |

   Compare `check` against step 1's list, command by command. A command Rogo runs that `check`
   does not is a **gap** — the one that matters most. A level missing, or one whose content does
   not match its meaning, is a gap too.
3. **Written down.** The repo's agent instructions (`AGENTS.md`, `CLAUDE.md`, whichever it has)
   carry the three levels as a table (command, what it runs, when) and one paragraph saying what
   `check` must hold: everything Rogo runs on a change request in this repo, so an issue is found
   before a change request gets new work; anything Rogo starts running joins `check` the same day.
   Missing or stale → a gap.
4. **Green on origin.** `git fetch`, then in a throwaway worktree of `origin/<default branch>` (and
   of any other branch change requests target here): install, run each command of step 1 as Rogo
   does. For each red one, name the command and its failing tests. Re-run each failing test file
   alone once: red again → **broken** (the branch needs a fix before its next change request);
   green → **flaky**, named (a flaky test can stop a change request at a good base). Remove the
   worktree.
5. **Local is not origin.** The base check reads origin, not this checkout: commits here not yet
   on origin, and a fix that exists only locally, are named. A branch is fixed for Rogo once the
   fix is pushed.

Gaps from 2 and 3: propose the exact edit (the scripts and the documentation section) and make it
only once the person says yes. Red from 4: never fixed here — named, with the failing tests.
Re-run step 4 after any edit to the scripts; it ends green or every red one is named.

### 7. Preview deploy — report, do not write

`_rogo/deploy.yaml` wires this repo's CRs to a preview-deploy receiver on a box
the operator controls. That is an infrastructure decision, not something to
write blind into a client's repository.

- If it exists: leave it. Confirm it parses as YAML: `command` a non-empty list of
  strings (required), `stop` the same (optional), `timeoutMs` a number ≤ 25 minutes
  (optional), `env` a map of strings (optional). Mention it in the report.
- If it is absent: say so in the report, in one line, with what it would need — the
  usual shape is
  ```yaml
  command: [/app/apps/api/scripts/preview/deploy-local.sh]
  env:
    PREVIEW_PORT_BASE: "<this repo's block in $SOURCE_ROOT/ports.md>"
  ```
  `setup-repo` allocates that port block. `PREVIEW_URL_HOST` belongs to the box's
  env, not the repo; `PREVIEW_PASS_ENV` (names from the repo's env file handed into
  the preview) only if the app needs them. The operator decides. Absent, Rogo's
  preview-deploy step has nothing to run and says so; nothing else breaks.

### 8. Final verification

Run both lints once more, back to back, and paste their summary lines. Both must
be clean: `Map is clean.`, and for documents no errors **and** no warnings —
`Catalog is clean.` prints even with warnings, so read its Warnings section too. If
either is not, you are not done — go back to that step.

### 9. Report

One report, these sections, in this order:

1. **Mode** — first run or refresh, and what existed before.
2. **Tooling** — each config you excluded `_rogo/` from (or found already
   excluding it), and every other formatter or linter the repo's scripts run
   that you did not touch.
3. **Architecture explanations** — each base file in the docs root: drafted, checked or
   corrected, and every gap the person left open (`> Gap:` lines).
4. **Code map** — the `rogo-code-map` report (table, unclaimed list, judgement
   calls). On a refresh: what drifted and what you changed; "nothing drifted" is a
   valid and welcome answer.
5. **Documents** — the `rogo-documents` report (table, sources each document was
   derived from, judgement calls, the base set's slots, the load per activity). On a refresh:
   same.
6. **Checks** — step 1's command list; the three levels and what each holds; every gap from 2
   and 3, and the edits made for it; step 4 per command and branch — green, or red with its broken
   and flaky tests; step 5's commits not on origin.
7. **deploy.yaml** — present and parsed, or absent and what it would need.
8. **Files written** — every path, so the human can `git add` exactly those. On a
   refresh with nothing drifted: "none".
9. **Outside this repo, still needed** — the rig prerequisites this skill cannot
   do and does not try to. List them; do not act on them:
   - the repo on the box and registered with the Rogo that governs it:
     `scripts/setup-repo/setup-repo <product-folder> <git-url> <repo> --envs … --govern …`
     in rogo-mvp (its README). It makes the folders and clone, the preview port block,
     the binds, and the org tree + repository row. A real product repo is never put in
     `seed.ts` and never governed by local or develop.
   - `_rogo/` on the default branch of the origin — Rogo reads it from there, so these
     files do nothing until the human commits and pushes them
   - the Rogo GitHub App installed **on this repo** (per owner *and* per repository
     selection), if real PRs are wanted and the URL is `github.com`; an ssh-alias URL is
     push-only — Rogo pushes the branch and a person opens the PR
   - the repo's own env values, if its checks need any (an `.npmrc` reading
     `${NPM_TOKEN}`): in `<product-folder>/_local/<repo>/.env`, the only copy anyone
     edits — never in a Rogo stack's env file (rogo-mvp `_docs/repo-management.md` §5).
     Without it the dev gate's install fails E401 and the step parks. If the repo has no
     `.env.checks.example`, name the keys its checks need so one can be added
   - a prod-role stack picks up a newly governed repo's binds only on its next deploy;
     until then a change request on it fails at its first clone

## Refresh discipline

A refresh run that finds nothing wrong **writes nothing**. The lints are the
verdict. Do not "tidy" a clean map or catalog; do not rewrite a document to say
the same thing better. Drift is: a new folder no functional area covers, a functional
area whose code moved, a document whose `activities` key is no longer live, a rule the repo's
own docs no longer state, an example path that no longer exists. Five more count as
drift even when both lints are clean:

- a functional area over the read bound, or a parent still holding a child's code
  (rogo-code-map step 6);
- a SOLID baseline that is missing or weaker than its shape (rogo-documents step 2);
- a base slot unfilled, or a base `_docs` file missing or stating a fact the code no longer
  bears out (step 3; rogo-documents refresh step 2);
- a binding document that fails the worth test (rogo-documents step 2);
- a command Rogo runs that `check` does not, a check level missing or undocumented, or a red
  command on origin's target branch (step 6).

Fix drift with the smallest edit, and name it.
