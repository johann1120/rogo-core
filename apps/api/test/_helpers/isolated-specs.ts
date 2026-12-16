// The unit specs that run in the `isolated` vitest project (`isolate: true`, a fresh module
// registry per file); every other unit spec runs in `default` with `isolate: false`, where the
// files of one worker share their imports instead of paying for the app's import again per file.
//
// A file belongs here when it replaces or re-imports modules — `vi.mock`, `vi.doMock`,
// `vi.unmock`, `vi.resetModules` — because without isolation a mock from one file would not
// apply to a module another file of the same worker already loaded, and a re-import would reset
// what the others share (`env.js`, read once at import). `test/unit/isolated-specs.spec.ts` fails
// when a `default` file uses one of those, or when a path here no longer exists; the leak hunt of
// _plans/faster-check-gates.md 4.4 moves here a file that leaks state into the files after it.
// Paths are relative to apps/api.
export const ISOLATED_SPECS = [
  'test/integration/read-only-worktrees.int.spec.ts',
  'test/unit/agent-execution/HeadlessSessionDriver.interrupted.baseline.spec.ts',
  'test/unit/agent-execution/HeadlessSessionDriver.save-failure.spec.ts',
  'test/unit/agent-execution/base-agent-session-end.baseline.spec.ts',
  // vi.mock of the trace store (model-step-tools 12.1).
  'test/unit/agent-execution/shell-call-audit.spec.ts',
  'test/unit/agent-execution/execution-profile-catalog.spec.ts',
  'test/unit/agent-execution/record-agent-trace-owner.spec.ts',
  'test/unit/agent-execution/session-capped-reason.spec.ts',
  'test/unit/agent-execution/text-completion-port.spec.ts',
  'test/unit/agent-execution/claude-credential.spec.ts',
  'test/unit/change-requests/claim-challenges.spec.ts',
  'test/unit/change-requests/decide/change-impact-shadow.spec.ts',
  'test/unit/change-requests/claim-reading-admission.spec.ts',
  'test/unit/change-requests/code-review-finding-claims.spec.ts',
  'test/unit/change-requests/claim-verifier-check.spec.ts',
  'test/unit/change-requests/cr-control-inputs.spec.ts',
  'test/unit/change-requests/design-correction-state.spec.ts',
  'test/unit/change-requests/dispatcher-control.spec.ts',
  'test/unit/change-requests/execute-activity-heartbeat.spec.ts',
  'test/unit/change-requests/final-fix-commit.spec.ts',
  'test/unit/change-requests/execute-activity-interrupted.spec.ts',
  'test/unit/change-requests/human-resolver-answers.spec.ts',
  'test/unit/change-requests/panel-claim-verdicts.spec.ts',
  'test/unit/change-requests/park-resumer.spec.ts',
  'test/unit/change-requests/preview-deployer-env.spec.ts',
  'test/unit/change-requests/preview-deployer-env.process.spec.ts',
  'test/unit/change-requests/prisma-cr-change-notifier.spec.ts',
  'test/unit/change-requests/resume-from-block-reason.spec.ts',
  'test/unit/change-requests/review-protocol/checkpoint-verifier.spec.ts',
  'test/unit/change-requests/review-panels-baseline.spec.ts',
  'test/unit/change-requests/review-panels-executor.spec.ts',
  'test/unit/change-requests/temporal-headless-intake-launcher.spec.ts',
  'test/unit/change-requests/temporal-workflow-health.spec.ts',
  'test/unit/change-requests/verification-limits.baseline.spec.ts',
  'test/unit/change-requests/verification-browser.baseline.spec.ts',
  // vi.mock of the verification process and the write guard (base-verification-runs-the-developer-gate-checks 3.2).
  'test/unit/change-requests/base-verification-failing-tests.spec.ts',
  'test/unit/change-requests/verification-runner-env.spec.ts',
  'test/unit/change-requests/verification-runner-env.process.spec.ts',
  'test/unit/change-requests/worker-interrupted-baseline.spec.ts',
  'test/unit/platform/settings-registry-env-declarations.spec.ts',
  'test/unit/run-insights/temporal-analysis-launcher.spec.ts',
  'test/unit/shared/github-app-auth-provider.spec.ts',
  'test/unit/shared/simple-git-ensure-bare-clone.spec.ts',
  'test/unit/shared/simple-git-ensure-bare-clone.process.spec.ts',
  'test/unit/shared/stream-consumer-loop.spec.ts',
  'test/unit/change-requests/plan-adherence-judge.spec.ts',
  'test/unit/shared/redis-logging.spec.ts',
  'test/unit/platform/otel-enabled-boot.spec.ts',
  'test/unit/platform/otel-http-span.spec.ts',
];
