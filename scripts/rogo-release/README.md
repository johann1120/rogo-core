# `rogo-release` — develop onto main, and the deploy checkouts onto that

```
rogo-release shyfox/rogo     # push develop to main, bring the deploy checkouts to it
rogo-admin deploy prod       # then ship it — a separate command, always
```

## The flow

```
you work here              GitHub            deploy tests + builds from here
_repos/rogo-mvp   ──1──►   main   ──2──►     _repos/rogo-mvp-prod      ──3──►  prod running
  (develop)              (origin)   ──2──►     _repos/rogo-mvp-develop   ──3──►  develop running
```

1. **rogo-release** pushes `develop` to `main` on GitHub (a fast-forward — git refuses anything else).
2. **rogo-release** moves the deploy checkouts, `_repos/rogo-mvp-prod` and `_repos/rogo-mvp-develop`,
   to that same commit.
3. **rogo-admin deploy** runs `rogo-deploy` on the environment's box, which tests that checkout
   (`pnpm check`) and builds — or uses the images the admin's agent pulled onto the box, and does neither — then
   starts it: `rogo-admin deploy prod`, `rogo-admin deploy develop` (develop is also deployed by
   the admin on every passed build). `_docs/deploy.md`, "Everyday commands".

Before this script, step 2 was by hand, and `deploy` refused with
`deploying <new> but …/rogo-mvp-prod is at <old>`.

## What it does, in order

| Step | What | Refuses when |
|------|------|--------------|
| 1 | Checks the edit repo (`_repos/rogo-mvp`), then prints the release's post-deploy status: the first line of `rogo-admin post-deploy show <sha>` (`post-deploy: green for <label> (build …)`; `_plans/post-deploy-bench.md` 5.3), and when it is not green that a deploy to an instance requiring green (`prod-mac04`) refuses the build. Told, never a refusal; `ROGO_ADMIN` names the command, and one that is missing or silent reads `unknown` | local `develop` ≠ `origin/develop` (push or pull first). Its working tree is not read: uncommitted work is not part of a release |
| 2 | `git push origin develop:main`, after listing the commits it ships | `main` has commits `develop` does not |
| 3 | Moves the edit repo's **local** `main` to the same commit (`git push origin develop:main` only updates GitHub's) | local `main` has commits `develop` does not |
| 4 | Updates Rogo's own clone of the repo (`_repos/<repo>.git`) from GitHub, fetched over the edit repo's URL. Rogo reads a repo's areas and rules from that clone without fetching, so this is what brings them to the release. Skipped when Rogo has no clone yet | the fetch fails |
| 5 | Moves each deploy checkout — `<repo>-prod`, and `<repo>-develop` if there is one — to the commit, detached, then `pnpm install --frozen-lockfile` and every package's `db:generate` script (Rogo: `prisma generate`) | a deploy checkout has local changes — someone edited it by hand; or a deploy holds that environment's `_<env>/.deploy/lock` (`rogo: REFUSED`, checked for every checkout here before any moves) |
| 5a | Moves each **named production instance**'s checkout the same way — `<repo>-<name>` beside an `_<name>/` whose `.env` says `ROGO_ENV=prod` (`_plans/deploy-instances.md` 1.3) — after checking its lock with the others. A folder of any other role is named in the output and left alone. A checkout of a longer name (`<repo>-eu-prod` beside `_eu-prod/`) is never taken for prod's | as step 5 |
| 5b | For an environment whose `_<env>/box` names another box (prod on mac03): the same move of its checkout **on that box**, over `ssh <box>` at the same path, then that box's `_repos/<repo>.git` fetched over the checkout's `origin`. This box's checkouts move too — `rogo-deploy`, `rogo-box` and the host check run from them | the checkout there has local changes, a deploy holds the lock there (`rogo: REFUSED`), or ssh, the fetch or the install fails |

It stops there. **It never deploys.**

The last block is always `── PASS` (what changed) or `── FAILED at <step>` (the reason, then what had
already changed). Running it again after a fix is safe: finished steps are skipped.

## Questions that came up

- **Does step 5 change prod?** No. Running prod builds from `_prod/builds/<commit>`, not from
  the checkout. The checkout only decides what the next `deploy` tests and builds.
- **Does it touch the prod database?** No. `prisma generate` writes code into
  `node_modules` and never connects to a database. Migrations run when `deploy` starts the new
  containers.
- **Why install at all?** `deploy` runs `pnpm check` in the prod checkout when the admin has no
  passed build of the commit. New code with the old `node_modules` or an old Prisma client fails
  that check on things that are fine.
- **Why does it touch Rogo's clone?** Rogo reads the areas and rules in `_rogo/` from its own
  clone of the repo, from disk — it does not go to GitHub on every read. The clone is updated here and
  whenever a new change request starts; a `_rogo/` change merged on GitHub in between is not seen
  until one of those happens.
- **When would I not want the checkout moved?** Almost never — hence on by default.
  `--no-checkout` exists for pushing to main without preparing a deploy. Note that `deploy`
  itself runs from that checkout (`~/bin/rogo-deploy` execs `…/rogo-mvp-prod/scripts/deploy`), so
  moving it also updates the deployer.
- **Rollback?** `rogo-admin rollback prod` moves the box's checkout back to the recorded
  `previous:` itself, then rolls back. A hand-typed `rogo-deploy rollback shyfox/rogo` needs the
  checkout moved back by hand first (`git -C _repos/rogo-mvp-prod checkout --detach <sha>`, then
  `pnpm install` and `db:generate`). This script only goes forward.

## Flags

| Flag | Effect |
|------|--------|
| `--no-checkout` | skip step 5 |
| `--dry-run` | print every step, run none |

## On PATH

`~/bin/rogo-release` is a two-line wrapper that execs the **edit repo's** copy
(`_repos/rogo-mvp/scripts/rogo-release/rogo-release`), so it runs from any folder. Not the
prod checkout's copy, as `~/bin/rogo-deploy` does: release runs *before* the prod checkout
has the new code. Writing it on a new box: `_docs/deploy.md`, First bring-up step 6; it is one
row of the box's state outside `SOURCE_ROOT` (`_docs/deploy.md`, "Box state vs repo state").
