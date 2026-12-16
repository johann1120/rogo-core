# harness-runtimes — what a code harness needs on disk

One folder per harness that ships a runtime of its own. Rogo owns the folder; the
harness's adapter under `apps/api/src/agent-execution/infrastructure/agents/harnesses/<id>/` is the only
code that reads it. Nothing else — no compose file, no deploy step, no env var — knows the
folder is there.

The contract a folder fulfils:

- `harness-runtimes/<id>/` is a self-contained pnpm workspace: its own `package.json`,
  `pnpm-workspace.yaml` and `pnpm-lock.yaml` pin the runtime. Native builds it needs are
  declared in its `pnpm-workspace.yaml` `allowBuilds`.
- `install.sh`, when present, does what `pnpm install` cannot — for dsh, one dry boot of its shipped `acp` profile,
  then `prove-patch.mjs`: one headless turn against a recorder on 127.0.0.1, failing unless the request carries the
  provider block's `body` (the dsh-llm-pi-ai patch under `patches/`, plan 5b.5). No outside network, no provider,
  no credential.
- Everything the runtime writes at run time lives OUTSIDE this folder, under
  `$DATA_DIR/harness/<id>/`. The folder is code and is never bind-mounted.
- The adapter finds the folder through `harnessDir('<id>')`
  (`infrastructure/agents/harness-root.ts`), which walks up from its own file to the
  directory holding `harness-runtimes/` — the same answer from a checkout and from an image.

Commands:

- `pnpm harnesses:install` — every folder: `pnpm install --frozen-lockfile`, then its
  `install.sh`. Run once per checkout and in the image build.
- `pnpm harnesses:verify` — every folder: the lockfile is in step with its manifest. Part of
  `pnpm check`.

A change under a folder needs an image rebuild (`docker compose build api`).
