# Activity Replay Bench

Use this Core CLI to preserve a CR, select one recorded attempt and compare offline preparations. A case holds evidence for the entire CR. A scenario pins a case version, record UUID and attempt number. A plan pins distinct scenarios and the number of repetitions and workers.

The default is offline. A prepared workspace does not count as a completed activity. The bench never starts a workflow. A live trial requires a complete development start and an isolated Claude Code or Codex subscription runner on macOS. Historical CR-8 supports Git reconstruction and inspection of prior records.

## Capture and inspect

Run from the Core checkout. Source access uses the Core copy resolver, read-only SQL scoped to the customer, repository and CR, and a Git pack from the governed mirror. No production application starts locally. Resolve ambiguous matches with `--customer` and `--uuid`. The source is read twice around the Git transfer. If the records move, capture refuses publication.

```sh
pnpm activity:bench -- matches --from prod --repository nexus-visuals --cr 8
pnpm activity:bench -- capture --from prod --repository nexus-visuals --cr 8 --name nexus-visuals-cr8-product-list
pnpm activity:bench -- list
pnpm activity:bench -- inspect nexus-visuals-cr8-product-list@1
pnpm activity:bench -- verify nexus-visuals-cr8-product-list@1
pnpm activity:bench -- prepare nexus-visuals-cr8-product-list@1 --record e4b893c3-cb8f-4142-b5fa-e0bfed843bd6 --attempt 1
pnpm activity:bench -- prepare nexus-visuals-cr8-product-list@1 --record 034450ea-f4e3-4da7-9d62-e03fc30e0a45 --attempt 1
```

Skip capture when the version already exists. Specify `--version 1` to require that exact unused version. The default is the next available version. Only acquisition needs the source. Inspection validates the stored checksums and Git pack, including object reachability. A missing object appears under `missing`. Attempt-specific uncertainties appear under `gaps`. Never pass a whole case or report directory to an agent.

Production preparation reconstructs the selected Git workspace and local origin from approved objects. Review uses the producer ID, and a revision needs a unique prior delivery from its failed list. The original result, sealed evidence, final CR document and other trials stay outside the restored workspace. A commit alone cannot recover dirty files, provider checkpoints or earlier database state. Standalone Git packs lack external submodule and LFS payloads, historical package caches and toolchain installations. An unavailable dependency can prevent preparation. Each captured Git command and source transfer has a 256 MiB output ceiling.

## Reconstruct a historical start

```sh
pnpm activity:bench -- reconstruct nexus-visuals-cr8-product-list@1 --record e4b893c3-cb8f-4142-b5fa-e0bfed843bd6 --attempt 1
pnpm activity:bench -- restore cd55d44b7c1f67052d1b4caa2de5745487dbf43a9dd214d81696e1cc1b5300e6
```

Use the full image digest returned by `reconstruct`. Each `restore` checks the image independently of the source case and creates a new private directory with `manifest.json`, `input.json`, `documents/`, `git/worktree` and `git/origin.git`. Inspect provenance and gaps before interpreting the reconstructed call. Both commands refuse live mode.

| CR-8 attempt | Record | Prior records | Tree prefix | Image bytes |
| --- | --- | ---: | --- | ---: |
| Developer | e4b893c3-cb8f-4142-b5fa-e0bfed843bd6 | 4 | f14b11e | 174,049,442 |
| Review | 034450ea-f4e3-4da7-9d62-e03fc30e0a45 | 5 | 306ab3d | 174,198,979 |
| Revision | b604701a-1992-4f3c-a816-ed393db435b7 | 5 | 306ab3d | 174,232,542 |

Each image recovers eight designs from retained sections and renders the accepted plan and phase plan with current Core. Historical title blocks and subsequent manual edits are unproven. Two area revisions survive. The first revision links 24 failed items to the rejection and recovers one matching comment. The exact workflow framing, raw scheduled input, pre-attempt CR version, dirty index and session checkpoint remain unavailable.

## Development capture

Set `ROGO_REPLAY_CAPTURE_CR` on an isolated Core development worker before the selected attempt, as described in [storage ownership](../storage-layer.md). The worker must share the private Core data root with the CLI. The recording includes parent rows, prior attempts, document revisions and a Git image when the worktree exists. Capturing full history on every attempt can be expensive. Disable the option after the fixture. Use the UUID and attempt from its start record.

```sh
pnpm activity:bench -- capture --from development --uuid "$CR" --record "$RECORD" --attempt 1 --name sample
pnpm activity:bench -- prepare sample@1 --record "$RECORD" --attempt 1
```

Development capture imports one pre-attempt image. Full dry preparation requires a headless assignment, a compatible image, Docker with pgvector PostgreSQL 18 and Redis 8 Alpine, a local Temporal test server and the pnpm offline store. It rebuilds the local snapshot, prepares independent disposable services twice, restores the CR through its store, exports its visible documents and stops at the headless runner. A disagreement or missing model request fails preparation. Prompt hashes use the current checkout. Production hashes remain reference data. Keep pricing and model access out of dry tests.

For new subscription captures the worker also records the original model request fingerprints, harness and session type. Capture the named case after the attempt. Compare `originalRequests` with `resolved.requests` and check `resolved.changedSinceCapture` for differences. The extra `isolated` digest covers developer tool changes inside replay. A continuation needs its original checkpoint. Multiple observed invocations and harness conflicts prevent a live run.

## Live development trials

Use a trusted Core checkout and a fresh, headless development capture. Live trials spend subscription capacity. Run one only when you intend to send the selected development inputs to the recorded provider.

```sh
pnpm activity:bench -- run sample@1 --record "$RECORD" --attempt 1 --live
```

The CLI takes two independent dry preparations before the live attempt. The third executor must present the same request fingerprint, model, effort and workspace. A resumed session, repeat invocation, incompatible snapshot or unsupported harness must stop before provider access. The macOS profile lets Claude read the trial worktree and write private scratch. Only the standard developer tool list enables native file edits in the linked worktree. Git metadata, Claude settings and exported CR records remain protected. Codex writes through the trial tool host with `write_file` and `edit_files`. The Codex process has no native write or shell access. The normal subscription gate sees the original writing contract. Each harness gets the isolated tools only after routing.

Both developers can use `isolated_shell` for Bash and `run_check` for repository checks. Each invocation gets a new offline copy, excluding Git metadata, CR exports, node_modules and credential paths. Use file tools to persist edits. Shell writes disappear when the command exits. The runner needs the local Docker socket and preinstalled `node:24.22.2` image. It runs as an unprivileged user without networking or host mounts, with 512 MiB temporary space, 768 MiB memory, one CPU, 128 processes and a 60 second command limit. The container receives no harness credentials. Use checks that work offline without installing dependencies. Managed verification scripts, spec manifests and formatters remain unavailable.

Inspect `evidence.result.commands` for command and output hashes, exit codes and timeout flags. Repository checks retain their results under `evidence.result.checks`. Compare `resolved.routing` with the original assignment. Level-three reviews apply the same effort increase as ordinary execution.

For developer trials, inspect `evidence.result.changes` in the private report. The bench records the Git tree IDs before the model drive and after execution, a SHA-256 digest of the raw Git binary diff and its base64 encoding in `patch`. Check the executor status separately. Even a rejected submission can leave a valid patch.

The trusted launcher reads the Core checkout's `.env` only for live trials. It requires the local PostgreSQL configuration on port 19303. Claude requires `CLAUDE_CODE_OAUTH_TOKEN`. It passes the development connection and login through a private pipe. The regular subscription gate reads `rogo_develop` settings and takes and releases its own headless leases there. Trial usage and cooldown writes stay in disposable PostgreSQL. Claude receives only its OAuth login, private state paths and a loopback proxy for TLS to `api.anthropic.com:443`. No login or database URL belongs in a saved scenario.

For Codex, use the ChatGPT plan login at Core's local `data/harness/codex/auth.json`. API keys are refused. The runner copies only session credentials into a fresh private home with no refresh token. It installs the pinned ACP and CLI from the offline pnpm store. The tested runtime uses Homebrew Node on Apple Silicon and the system CA bundle. The sandbox permits the local session tool host and a TLS tunnel to `chatgpt.com:443`. Every model request in the rollout must agree on the recorded model. A missing rollout fails verification.

Inspect `rows[].evidence.result` for the activity output, artifacts, errors, per-drive model, effort, usage and network counts. A successful activity with an unverified assignment still fails the trial. A failed drive may have used tokens. Unreported usage stays unknown. Preserve the run ID when diagnosing a refusal.

## Repeated trials

```sh
pnpm activity:bench -- scenario save product-list-developer --case nexus-visuals-cr8-product-list@1 --record e4b893c3-cb8f-4142-b5fa-e0bfed843bd6 --attempt 1
pnpm activity:bench -- scenario list
pnpm activity:bench -- scenario run product-list-developer@1 --trials 3
pnpm activity:bench -- plan save developer-mix --scenarios small-fix@1,medium-change@1,product-list-developer@1 --trials 3 --parallel 3
pnpm activity:bench -- plan inspect developer-mix@1
pnpm activity:bench -- plan run developer-mix@1
pnpm activity:bench -- runs
pnpm activity:bench -- report "$BASELINE_ID"
pnpm activity:bench -- compare "$BASELINE_ID" "$CANDIDATE_ID"
```

Save the returned `id` from each invocation. Edit locally between runs. Each run takes one snapshot including new, edited and deleted execution inputs. Repetitions start in scenario order. The ledger keeps an initial record and each finished trial independently. Ctrl-C stops new work. If a process dies before the final report, find the records with the same run prefix using `runs` and inspect them individually. Never retry a model call automatically.

Comparison groups the same case version and attempt, checks digests, averages repetitions within each group and then weights eligible groups equally. Inspect individual rows for regressions and failed checks. Unpriced data remains null. Dry preparation has no model completion rate.

## CR-8 evidence on 2026-12-24

The first case used a scoped snapshot taken at 19:45:13 UTC. Publishing 184,719,857 payload bytes took 2.441 seconds and offline verification took 5.605 seconds. All 25 referenced Git objects were available. Developer and reviewer reconstructions took 27.653 and 25.533 seconds. Their shared HEAD hid 31 changed files. The first reviewer used the developer's pinned tree. Historical index and untracked state, the pre-attempt CR document and session evidence remain unknown. The available sealed workflow histories covered generations 7 and 8, while this selection needs generation 9.

Two dry batches each prepared nine workspaces in 25.9 and 26.9 seconds, at most three at a time. These used CR-8 and two synthetic Git controls. All three selections matched. HEAD stayed fixed and the snapshot digest changed after a temporary prompt block was added. These timings measure workspace preparation only. No original model output was reproduced.

## Rebuilt executor verification

The separate `triage-mix@2` experiment paired that same CR-8 Git reconstruction with synthetic two-file and 122-file development repositories. Each development trial restored its start in two independent executor processes. The three preparations started within one millisecond of each other. All three case digests, restored trees and assignments matched across batches. The two restored development database digests were stable too. The production selection had no historical database image.

| Measurement | Baseline | Temporary triage prompt edit |
|---|---|---|
| Batch elapsed | 26.611 s | 22.826 s |
| Mean preparation across 3 selections | 26.079 s | 21.198 s |
| System request hash prefix, both development selections | `6ccf53ec` | `87619083` |
| Settings hash prefix | `2bf32828` | `2bf32828` |
| Eligible model completions | 0 | 0 |

A separate local change to the activity definition replaced one prompt block with a newly added block. The small fixture's system hash changed to `11f54f4b` with the same settings. Both temporary edits were restored. The focused regressions passed 102 tests across 17 files. The separate real-process selection passed 11 tests across five files, including database and document restoration, Git isolation, a symlink refusal, session separation and snapshot behavior. These selections overlap. Subscription contention used a fake store.

## Live fixture results

On 2026-12-24 a single synthetic design triage completed on Claude Code, Claude Opus 5.5 at medium effort. The first attempts exposed a temp-directory restriction. The launcher now sets both `TMPDIR` and `CLAUDE_CODE_TMPDIR` to the trial's private directory. The failed attempts recorded no confirmed model usage. They are excluded from the following paired comparison.

The `triage-live@1` plan used the same two development cases as the dry experiment. Each batch ran one trial per case with parallelism two. A temporary prompt edit changed only the system hash among the five request fingerprints. Both workspace trees and restored database digests matched. The edited batch's harness calls overlapped for 12.313 seconds. The second snapshot also included additional safety checks and timing instrumentation. These small samples verify execution and accounting only.

| Measurement | Baseline | Edited prompt |
|---|---|---|
| Verified completions | 2 of 2 | 2 of 2 |
| Batch elapsed | 38.835 s | 36.863 s |
| Mean tokens | 68,396.5 | 79,559 |
| Sum of reported USD estimates | 0.277694 | 0.279177 |

The estimates are SDK usage figures for a subscription. No live CR-8 developer or reviewer ran. No development leases or active cooldowns remained after the test.

See [disk ownership and removal](../environments.md#activity-replay-storage).


## Developer control on 2026-12-24

The synthetic case `developer-control@1` asked for one new file, `greeting.txt`, containing `Hello, world!` and a newline. The first trial produced the patch, but the executor rejected the submission because the restored checkout was absent from Git's worktree registry. The bench now restores a linked checkout and checks registration before invocation. The same saved case then passed.

The next two batches each used three parallel trials. A temporary sentence asked the developer to name changed files in its summary. All six submissions passed on Claude Opus 5.5 at medium effort. They produced identical patches, database digests, documents, starting trees, user messages, session, tools and settings at the same Core HEAD. The only request fingerprint that changed was the system message.

| Batch | Core digest prefix | System digest prefix | Completed | Elapsed | Mean estimated USD |
| --- | --- | --- | --- | --- | --- |
| Baseline | b465115c | 0790a72c | 3/3 | 49.22 s | 0.2186 |
| Edited prompt | 3d9c6986 | 008bd66e | 3/3 | 49.68 s | 0.2265 |

These measurements verify repeatability on the fixture. They do not establish production performance or a quality improvement.

## Codex control on 2026-12-24

A synthetic design triage on GPT-6.3 Astra at medium effort completed through Codex ACP with 17,244 reported tokens and an estimated USD 0.2090. The tunnel allowed 19 connections and refused eight requests outside the allowed destination. Earlier attempts failed during catalog loading and workspace discovery. The isolated launcher now builds the catalog from its private home and can read the system CA bundle.


## Checked developer and reviewer controls

On 2026-12-24, `checked-greetings@1` ran Claude and Codex developer cases in parallel. Both created exactly the same greeting patch. All three isolated shell calls and all five npm checks returned zero. An independent Claude level-three review started with the synthetic delivery at its original uncommitted tree, ran the npm test again and submitted a verdict at xhigh effort. The reviewer never received the developer trial reports. These were development fixtures.

```sh
pnpm activity:bench -- report run-a77c7d2c-2b2d-4055-b347-a5f7d000577b@1
pnpm activity:bench -- report run-3c64df41-fee2-48c4-80b6-b0c01bb4054e@1
```

## Measure a developer and reviewer together

```sh
pnpm activity:bench -- pair checked-codex@1 greeting-review@1 --live --rounds 2
pnpm activity:bench -- report "$PAIR"
pnpm activity:bench -- compare "$BASELINE_PAIR" "$CANDIDATE_PAIR"
```

Use two trusted headless development cases. The developer supplies the CR, workspace, phase and upstream records. The second case supplies the level-three review definition and reviewer assignment only. The bench creates a new review record, restores the developer's resulting files and inserts the fresh delivery into the isolated review database. It checks that review leaves the tree unchanged. A rejection carries the review comments and failed list to the next developer turn. Approval ends the run. Two rounds allow one revision. The limit is five rounds. Exhaustion returns a rejected report and a nonzero exit.

Each turn uses its own fresh session and two dry preparations. The handoff reconstructs activity rows for the bench. It does not advance a Temporal workflow or reproduce historical session state. The linked command excludes historical CR-8. Its saved plan remains an offline set of independent starts.

Keep both case versions and the round limit fixed. Change one role at a time and compare repeated pairs. Inspect the patch, checks and findings alongside first-pass approval, revision count, final decision, elapsed time, tokens and estimated cost. A more permissive reviewer can raise approval rates while missing defects. Elapsed time includes turn preparation and isolation, excluding the shared snapshot build. Missing usage leaves the corresponding total unknown.

### Check whether a reviewer catches a defect

The local private bank contains two synthetic reviewer controls with identical requirements, developer claims and reviewer configuration. Only the final newline in greeting.txt differs. The correct delivery should be approved and the missing newline should be rejected. A completed trial means the executor finished. Inspect the actual decision and repository check in each result.

```sh
pnpm activity:bench -- plan run greeting-review-controls@1 --live
pnpm activity:bench -- pair greeting-revision@1 greeting-review@1 --live --rounds 2
```

The second command starts at a revision with the flawed file and a real rejection comment. It measures recovery from that point. Its first-pass metric refers to the first review of the fix. The initial rejection is outside the timed run. The reconstructed fixture has fresh attempt identifiers and no later answer. Check that the final file equals `Hello, world!` followed by one newline, the test passes, and the reviewer approves. These small controls exercise one known defect. Broader claims about quality need additional cases.
