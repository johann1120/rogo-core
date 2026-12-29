// Byte identity (_plans/one-citation-reader-and-shared-helpers.md, Phase 0, step 0.3): bytes that
// are stored or compared, each site on fixed inputs, its exact output kept in
// test/fixtures/byte-identity/<set>.json. One block per set below, each with its own header. A
// changed row is a bug unless a plan lists it; `ROGO_BASELINE_WRITE=1` rewrites a set's file.
/* eslint-disable security/detect-non-literal-fs-filename -- temporary folders made by this spec */

import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CompiledDocument, EpicPlan, Obligation, ObligationAnswer } from '@rogo/api-schemas';
import {
  DEFAULT_DOCUMENTS_CONFIG,
  readReviewerVerdict,
  schemaIssueLines,
  schemaIssueList,
  schemaIssuePath,
  schemaIssuesOf,
} from '@rogo/api-schemas';
import {
  errorMessage,
  headings,
  lineWindow,
  sectionSlug,
  slug,
  splitFrontmatter,
  splitLines,
} from '@rogo/api-schemas/primitives';
import { afterAll, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { AgentConfig, AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { modelWord } from '../../../src/agent-execution/core/domain/agent-name.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { stepSessionKey } from '../../../src/agent-execution/core/domain/session-key.js';
import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { ToolCallRefusedError } from '../../../src/agent-execution/core/ports/session-tools.js';
import { claudeProjectSlug } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/transcript-files.js';
import { cassetteKey } from '../../../src/agent-execution/infrastructure/agents/harnesses/record-replay/runCassette.js';
import { ClaudeCodeHeadlessAgent } from '../../../src/agent-execution/infrastructure/agents/model-agent.js';
import { notesRule } from '../../../src/change-requests/core/cr-intake/gate/proposal.js';
import { nullProposal } from '../../../src/change-requests/core/cr-intake/null-proposals.js';
import { workItemDigest } from '../../../src/change-requests/core/cr-intake/run.js';
import { toIntakeResult } from '../../../src/change-requests/core/cr-intake/to-intake-result.js';
import { itemKey } from '../../../src/change-requests/core/decide/gate-ledger/items.js';
import { documentRevisionIdentity } from '../../../src/change-requests/core/deliverables/document-revision.js';
import { CrDocumentRetention } from '../../../src/change-requests/core/deliverables/retention.js';
import { bareSubmission } from '../../../src/change-requests/core/deliverables/submission-file.js';
import { redlineDocuments } from '../../../src/change-requests/core/design-review/redline.js';
import {
  checkFingerprintKey,
  verificationSettingsDigest,
} from '../../../src/change-requests/core/domain/check-fingerprint.js';
import { hashDefinitions } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import type { RepoEnvSource } from '../../../src/change-requests/core/domain/repo-env.js';
import { testSelectionText } from '../../../src/change-requests/core/domain/test-selection.js';
import { workflowIdFor } from '../../../src/change-requests/core/domain/workflow-id.js';
import { previewTokenOf } from '../../../src/change-requests/core/pipeline/redo/preview.js';
import {
  registerActivityHeartbeat,
  resetActivityHeartbeat,
} from '../../../src/change-requests/core/ports/ActivityHeartbeat.port.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerStepCommentService,
  resetStepCommentService,
} from '../../../src/change-requests/core/ports/StepCommentService.port.js';
import { canonicalJson as projectionCanonicalJson } from '../../../src/change-requests/core/state/projection.js';
import { digestOf as budgetDigestOf } from '../../../src/change-requests/core/structured-contract/budget-continuation-evidence.js';
import {
  denialReason,
  gateSubmit,
} from '../../../src/change-requests/core/structured-contract/build-config.js';
import { workRevisionOf } from '../../../src/change-requests/core/structured-contract/completion/document-script-check.js';
import { uniqueCodes } from '../../../src/change-requests/core/structured-contract/gate-findings.js';
import {
  cutJoined,
  cutProse,
} from '../../../src/change-requests/core/structured-contract/prose-cut.js';
import {
  answerDigest,
  excerptDigest,
} from '../../../src/change-requests/core/structured-contract/validation-record.js';
import { regressionSpecFileName } from '../../../src/change-requests/features/regression-pipeline/generateRegressionTest.js';
import type { CrTrace } from '../../../src/change-requests/features/regression-pipeline/reconstructTrace.js';
import { ChildProcessVerificationRunner } from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import {
  hashDocuments,
  hashPaths,
  hashText,
} from '../../../src/change-requests/infrastructure/seeds/SourceFingerprints.js';
import {
  activityRecordIdFor,
  deterministicUuid,
} from '../../../src/change-requests/infrastructure/temporal/activity-record-id.js';
import { section } from '../../../src/governance/core/design-decision-driven-governance/compile.js';
import { documentDigest } from '../../../src/governance/core/document-driven-governance/compile.js';
import { profileDigest } from '../../../src/governance/core/document-driven-governance/profile.js';
import { obligationDigest } from '../../../src/governance/core/obligation-ledger/extract.js';
import { ledgerDigestOf } from '../../../src/governance/core/obligation-ledger/ledger.js';
import { approvalDedupeKey } from '../../../src/platform/core/agent-approvals/ApprovalService.js';
import { canonicalJson as approvalCanonicalJson } from '../../../src/platform/core/agent-approvals/executors.js';
import { systemText } from '../../../src/platform/core/audit/text.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FileTokenStore } from '../../../src/platform/features/mcp/editor/file-store.js';
import { lockPathOf } from '../../../src/platform/features/mcp/editor/token.js';
import { refusalOf } from '../../../src/platform/features/mcp/stateless-server.js';
import {
  canonicalize,
  contentHash,
} from '../../../src/platform/infrastructure/observability/crCapsule.js';
import { eventIdOf } from '../../../src/run-insights/core/bot-hooks/BotHooks.js';
import { findingFingerprint } from '../../../src/run-insights/core/run-analysis/domain/finding.js';
import {
  canonicalJson,
  payloadDigest,
  sha256,
  shortDigest,
} from '../../../src/shared/core/domain/content-digest.js';
import { CrNotControllableError } from '../../../src/shared/core/domain/errors.js';
import { REPLY_ISSUE_TEXT, readJsonReply } from '../../../src/shared/core/domain/model-reply.js';
import { nameBasedUuid } from '../../../src/shared/core/domain/name-based-uuid.js';
import { SecretBox } from '../../../src/shared/core/domain/secrets.js';
import { composeClonePath, slugify } from '../../../src/shared/core/domain/slug.js';
import { FakeActivityHeartbeat } from '../../../src/shared/core/ports/__fakes__/FakeActivityHeartbeat.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { slugify as fakeServiceSlugify } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { fakeCrEvidenceRows } from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { FakePromptResolver } from '../../../src/shared/core/ports/__fakes__/FakePromptResolver.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { HttpError } from '../../../src/shared/features/_shared/httpErrors.js';
import { gitFallback } from '../../../src/shared/infrastructure/git/git-failure.js';
import { AttachmentsService } from '../../../src/work-tracking/core/attachments/attachments.js';
import { TargetChatRefusedError } from '../../../src/work-tracking/core/target-chat/errors.js';
import { buildProposeTool } from '../../../src/work-tracking/core/target-chat/proposals.js';
import { WorkItemProblemsError } from '../../../src/work-tracking/core/work-items/errors.js';
import {
  httpErrorOf,
  problemsError,
} from '../../../src/work-tracking/features/work-items/http-errors.js';
import { LEDGERLY, LEDGERLY_ADMIN, workItemOf } from '../../_helpers/cr-intake.js';
import { extractFunction } from '../../_helpers/extract-function.js';
import { ensureCrRow, TestCrEvidence } from '../../_helpers/store-facts.js';
import { TestStepComments } from '../../_helpers/store-records.js';
import {
  attempt,
  type FixedIssue,
  ISSUE_SETS,
  isExtractionFailure,
  issuesSchema,
  jsonValues,
  NON_ASCII,
  nestedValue,
  over,
  type Row,
  SLUG_INPUTS,
  show,
  storedBaseline,
  TEXTS,
  zodErrorOf,
} from '../../fixtures/byte-identity/rows.js';

// ── canonical-json ───────────────────────────────────────────────────────────────────────────

// BASELINE — _plans/one-citation-reader-and-shared-helpers.md, Phase 0, step 0.3: every
// canonical-JSON copy under apps/api/src — the text each one makes of the same fixed values — kept
// in test/fixtures/byte-identity/canonical-json.json. The copies sort keys differently (by UTF-16
// code unit, by locale, by locale `'en'`), drop or keep `undefined`, and treat a Date three ways;
// the fixed values (rows.ts `jsonValues`) carry keys that tell those orderings apart. Phase 6.3
// moves a copy onto `content-digest.ts` `canonicalJson` only where these bytes are identical: a
// row whose site moves switches its `run`, and its bytes must not change. A changed row is a bug
// unless the phase lists it. `ROGO_BASELINE_WRITE=1` rewrites the file.
//
// The digests built over these texts are pinned in byte-identity.spec.ts; the
// fixed-order `JSON.stringify` copies (runCassette, the verification env digest, preview tokens)
// are pinned there through their digests.
{
  const SRC = 'apps/api/src';
  const id = (file: string, fn: string): string => `${SRC}/${file}:${fn}`;

  // A module-private copy, cut out of its file and run as it is.
  function privateCopy(file: string, name: string): (value: unknown) => unknown {
    return extractFunction<(value: unknown) => unknown>(
      fileURLToPath(new URL(`../../../src/${file}`, import.meta.url)),
      name,
    );
  }

  // Each copy over every fixed value; a copy that returns a value rather than text is shown as the
  // JSON its caller makes of it.
  const copy = (file: string, fn: string, run: (value: unknown) => unknown): Row => ({
    id: id(file, fn),
    run: () => over(jsonValues(), run),
  });

  const rows: Row[] = [
    copy('shared/core/domain/content-digest.ts', 'canonicalJson', (value) => canonicalJson(value)),
    copy('change-requests/core/state/projection.ts', 'canonicalJson', (value) =>
      projectionCanonicalJson(value),
    ),
    copy('platform/core/agent-approvals/executors.ts', 'canonicalJson', (value) =>
      approvalCanonicalJson(value),
    ),
    copy('platform/infrastructure/observability/crCapsule.ts', 'canonicalize', (value) =>
      canonicalize(value),
    ),
    copy(
      'run-insights/core/bot-hooks/BotHooks.ts',
      'canonical',
      privateCopy('run-insights/core/bot-hooks/BotHooks.ts', 'canonical'),
    ),
    // `sameJson` compares `JSON.stringify(canonical(x))`.
    copy('models/core/domain/providers/changes.ts', 'canonical', (value) =>
      JSON.stringify(privateCopy('models/core/domain/providers/changes.ts', 'canonical')(value)),
    ),
    // Moved to `content-digest.ts` as `payloadCanonical` (plan-review-on-the-shared-doer-reviewer-
    // base 3.3); the row keeps its key, and its bytes must not change.
    copy(
      'change-requests/core/review-protocol/revise-run.ts',
      'canonical',
      privateCopy('shared/core/domain/content-digest.ts', 'payloadCanonical'),
    ),
    copy(
      'change-requests/core/domain/check-fingerprint.ts',
      'canonical',
      privateCopy('change-requests/core/domain/check-fingerprint.ts', 'canonical'),
    ),
    copy(
      'change-requests/core/domain/definition-snapshot.ts',
      'canonical',
      privateCopy('change-requests/core/domain/definition-snapshot.ts', 'canonical'),
    ),
    copy(
      'change-requests/core/domain/functional-area-list.ts',
      'stableJson',
      privateCopy('change-requests/core/domain/functional-area-list.ts', 'stableJson'),
    ),
    copy(
      'change-requests/core/cr-intake/proposal-diff.ts',
      'canonical',
      privateCopy('change-requests/core/cr-intake/proposal-diff.ts', 'canonical'),
    ),
    // The invariant monitor's in-memory key: a violation's detail, one level key-sorted.
    {
      id: id('platform/features/invariants/invariantMonitor.ts', 'violationKey'),
      run: () => {
        const violationKey = privateCopy(
          'platform/features/invariants/invariantMonitor.ts',
          'violationKey',
        );
        return over(
          {
            message: { invariant: 'one-park', changeRequestId: 'cr-1', message: NON_ASCII },
            occurredAt: {
              invariant: 'edge',
              changeRequestId: 'cr-1',
              message: 'm',
              detail: { from: 'a', to: 'b', occurredAt: '2026-10-29T12:00:00.000Z' },
            },
            sequence: {
              invariant: 'edge',
              changeRequestId: 'cr-1',
              message: 'm',
              detail: { prevTo: 'a', nextFrom: 'b', generation: 2, seq: 7 },
            },
            rest: {
              invariant: 'shape',
              changeRequestId: null,
              message: 'm',
              detail: { index: 3, z: 1, B: NON_ASCII, a: { y: 2, x: 1 }, é: null },
            },
          },
          (violation) => violationKey(violation),
        );
      },
    },
  ];

  const baseline = storedBaseline('canonical-json');

  describe('byte identity — canonical-json', () => {
    afterAll(() => {
      baseline.flush(rows);
    });

    it('names each row once, and every stored row has its row', () => {
      const { ids, stored } = baseline.idsOf(rows);
      expect(new Set(ids).size).toBe(ids.length);
      expect(stored).toEqual(ids);
    });

    it.each(rows)('$id', async (row) => {
      const { actual, stored } = await baseline.outputOf(row);
      expect(actual).toEqual(stored);
    });
  });
}

// ── digests ──────────────────────────────────────────────────────────────────────────────────

// BASELINE — _plans/one-citation-reader-and-shared-helpers.md, Phase 0, step 0.3: every
// `createHash(…)` site under apps/api/src (sha256, and the sha1/md5 ids beside them), each on fixed
// inputs, its exact output kept in test/fixtures/byte-identity/digests.json. Phase 6.3 moves these
// sites onto `sha256` / `shortDigest`: a row whose site moves switches its `run` to the new call,
// and its bytes must not change. A changed row is a bug unless the phase lists it.
// `ROGO_BASELINE_WRITE=1` rewrites the file (test/fixtures/byte-identity/rows.ts).
//
// 6.3: every site but the exceptions `content-digest.ts`'s header lists now calls `sha256` /
// `shortDigest`; no site function was deleted, so each row still runs its site, the helper handed
// in where the site is cut out of its file.
//
// A row is keyed `<repo-relative file>:<function>`. A digest computed inline in a bigger function
// is pinned through the smallest caller that reaches it with a fixed input; a module-private
// function through `extractFunction` (test/_helpers/extract-function.ts), its non-builtin imports
// handed in. The deterministic UUIDs (sha1) are in byte-identity.spec.ts; the
// canonical-JSON copies feeding several of these digests in byte-identity-canonical-json.
{
  const SRC = 'apps/api/src';
  const id = (file: string, fn: string): string => `${SRC}/${file}:${fn}`;
  // The absolute path of a source file, for `extractFunction`.
  const src = (file: string): string =>
    fileURLToPath(new URL(`../../../src/${file}`, import.meta.url));

  type AnyFn = (...args: never[]) => unknown;

  const noop = (): undefined => undefined;
  const silent = { debug: noop, info: noop, warn: noop };
  const silentLogger = (): typeof silent => silent;

  // A temporary folder holding `files` (relative path → content) and `links` (path → target),
  // removed after `use`.
  async function withTree<T>(
    files: Readonly<Record<string, string>>,
    use: (root: string) => Promise<T>,
    links: Readonly<Record<string, string>> = {},
  ): Promise<T> {
    const root = await mkdtemp(path.join(tmpdir(), 'rogo-byte-identity-'));
    try {
      for (const [rel, content] of Object.entries(files)) {
        await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
        await writeFile(path.join(root, rel), content);
      }
      for (const [rel, target] of Object.entries(links))
        await symlink(target, path.join(root, rel));
      return await use(root);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  const TREE = {
    'a.txt': TEXTS.ascii,
    'dir/b.txt': TEXTS.crlf,
    'dir/nested/c.txt': TEXTS.trailingNewline,
    'Риски.md': NON_ASCII,
    'empty.txt': '',
  };

  // The verification env digest of a resolved env source; `null` as the change request: none named.
  async function envDigestOf(
    found: RepoEnvSource | null,
    changeRequestId: string | null = 'cr-1',
  ): Promise<string> {
    const runner = new ChildProcessVerificationRunner(() => Promise.resolve(found));
    const reader = runner as unknown as { envDigest(id?: string): Promise<string> };
    return changeRequestId === null ? reader.envDigest() : reader.envDigest(changeRequestId);
  }

  // The work's files as a reader returns them: the first read, every other one `notChecked`.
  const readsWith =
    (notChecked: string) =>
    (paths: readonly string[]): ReturnType<Parameters<typeof workRevisionOf>[3]> =>
      Promise.resolve(
        paths.map((relPath, index) =>
          index === 0
            ? { path: relPath, content: TEXTS.crlf }
            : { path: relPath, content: null, notChecked },
        ),
      ) as ReturnType<Parameters<typeof workRevisionOf>[3]>;

  // A git answering `rev-parse`, `symbolic-ref` (a ref, or a failure: detached) and `for-each-ref`.
  const gitWith = (symbolic: string | Error) => ({
    raw: (args: readonly string[]): Promise<string> => {
      if (args[0] === 'rev-parse') return Promise.resolve('0123abcd\n');
      if (args[0] === 'symbolic-ref') {
        return symbolic instanceof Error ? Promise.reject(symbolic) : Promise.resolve(symbolic);
      }
      return Promise.resolve('aaa refs/heads/main\nbbb refs/heads/Риски\n');
    },
  });

  // ── the rows ────────────────────────────────────────────────────────────────────────────────

  const rows: Row[] = [
    {
      id: id('shared/core/domain/content-digest.ts', 'sha256'),
      run: async () => ({
        ...(await over(TEXTS, (text) => sha256(text))),
        bytes: sha256(Buffer.from(NON_ASCII, 'utf8')),
      }),
    },
    {
      id: id('platform/infrastructure/observability/crCapsule.ts', 'contentHash'),
      run: () => over(TEXTS, (text) => contentHash(text)),
    },
    {
      id: id('governance/core/obligation-ledger/ledger.ts', 'ledgerDigestOf'),
      run: () =>
        over<Pick<Obligation, 'id' | 'digest'>[]>(
          {
            none: [],
            one: [{ id: 'rule.a#1', digest: '2ee9ae0a' }],
            ordered: [
              { id: 'rule.a#1', digest: '2ee9ae0a' },
              { id: `${NON_ASCII}#2`, digest: '00000000' },
            ],
          },
          (obligations) => ledgerDigestOf(obligations),
        ),
    },
    {
      id: id('governance/core/obligation-ledger/extract.ts', 'obligationDigest'),
      run: () =>
        over<[string, string, string, boolean]>(
          {
            plain: ['rule.a#1', 'must', 'Every route logs through getLogger.', false],
            answeredInWork: ['rule.a#1', 'must', 'Every route logs through getLogger.', true],
            empty: ['', '', '', false],
            nonAscii: [`${NON_ASCII}#3`, 'guideline', NON_ASCII, false],
            crlf: ['rule.b#1', 'explain', TEXTS.crlf, true],
          },
          ([obligationId, level, text, answered]) =>
            obligationDigest(obligationId, level, text, answered),
        ),
    },
    {
      id: id('governance/core/document-driven-governance/profile.ts', 'profileDigest'),
      run: () =>
        over<Pick<CompiledDocument, 'id' | 'digest'>[]>(
          {
            none: [],
            two: [
              { id: 'arch.observability-framework', digest: 'c2c83a8a' },
              { id: `rule.${NON_ASCII}`, digest: 'deadbeef' },
            ],
          },
          (entries) => profileDigest(entries),
        ),
    },
    {
      id: id('governance/core/document-driven-governance/compile.ts', 'documentDigest'),
      run: () =>
        over<[string, string, string, string | undefined]>(
          {
            noModality: [
              'rule.log-through-getlogger',
              'Log through getLogger.',
              'blocking',
              undefined,
            ],
            modality: ['rule.log-through-getlogger', 'Log through getLogger.', 'blocking', 'must'],
            empty: ['', '', '', ''],
            nonAscii: [`std.${NON_ASCII}`, NON_ASCII, 'advisory', 'should'],
            crlf: ['std.crlf', TEXTS.crlf, 'advisory', undefined],
          },
          ([documentId, statement, severity, modality]) =>
            documentDigest(documentId, statement, severity, modality),
        ),
    },
    {
      id: id('platform/features/mcp/editor/token.ts', 'lockPathOf'),
      run: () =>
        over({ url: 'https://rogo.example.com', empty: '', nonAscii: NON_ASCII }, (key) =>
          lockPathOf('/locks', key),
        ),
    },
    {
      id: id('platform/features/mcp/editor/file-store.ts', 'FileTokenStore.pathOf'),
      run: () =>
        over({ url: 'https://rogo.example.com', empty: '', nonAscii: NON_ASCII }, (key) =>
          new FileTokenStore('/credentials').pathOf(key),
        ),
    },
    {
      id: id(
        'agent-execution/infrastructure/agents/harnesses/record-replay/runCassette.ts',
        'cassetteKey',
      ),
      run: () =>
        over<Partial<RunParams>>(
          {
            minimal: { prompt: 'Do it.', model: 'claude-sonnet-5-5', cwd: '/data/worktrees/cr-1' },
            full: {
              prompt: TEXTS.crlf,
              systemPromptAppend: NON_ASCII,
              model: 'claude-opus-5-5',
              maxTurns: 40,
              permissionMode: 'bypassPermissions',
              settingSources: ['project'],
              additionalDirectories: ['/data/docs', '/data/Риски'],
              cwd: '/data/worktrees/cr-2',
            },
          },
          (params) => cassetteKey(params as RunParams),
        ),
    },
    {
      id: id('work-tracking/core/agent-interface/watch.ts', 'linkSetOf'),
      run: () => {
        const linkSetOf = extractFunction<(crs: { id: string; status: string }[]) => string>(
          src('work-tracking/core/agent-interface/watch.ts'),
          'linkSetOf',
          { shortDigest },
        );
        return over(
          {
            none: [],
            unsorted: [
              { id: 'cr-b', status: 'merged' },
              { id: 'cr-a', status: NON_ASCII },
              { id: 'cr-A', status: 'running' },
            ],
          },
          (crs) => linkSetOf(crs),
        );
      },
    },
    {
      id: id('run-insights/core/bot-hooks/BotHooks.ts', 'eventIdOf'),
      run: () =>
        over<Parameters<typeof eventIdOf>[0]>(
          {
            published: {
              eventId: 'evt-1',
              type: 'cr.state.changed',
              changeRequestId: 'cr-1',
              occurredAt: '2026-10-29T12:00:00.000Z',
              data: {},
            },
            derived: {
              eventId: '',
              type: 'cr.state.changed',
              changeRequestId: 'cr-1',
              occurredAt: '2026-10-29T12:00:00Z',
              data: nestedValue(),
            },
            derivedNoId: {
              type: 'cr.pr.opened',
              changeRequestId: 'cr-2',
              occurredAt: '2026-10-29T14:00:00+02:00',
              data: { b: NON_ASCII, a: [1, null] },
            } as unknown as Parameters<typeof eventIdOf>[0],
          },
          (event) => eventIdOf(event),
        ),
    },
    {
      id: id('shared/core/domain/secrets.ts', 'SecretBox'),
      run: () =>
        over(TEXTS, (material) =>
          (new SecretBox(material) as unknown as { key: Buffer }).key.toString('hex'),
        ),
    },
    {
      id: id(
        'change-requests/infrastructure/git/ChildProcessVerificationRunner.ts',
        'ChildProcessVerificationRunner.envDigest',
      ),
      run: async () => ({
        noChangeRequest: await attempt(() => envDigestOf(null, null)),
        noSource: await attempt(() => envDigestOf(null)),
        missingFile: await attempt(() =>
          envDigestOf({
            file: '/rogo-byte-identity/absent/.env',
            envPath: '.env',
            maskKeys: ['TOKEN', NON_ASCII],
          }),
        ),
        refusedPlacement: await attempt(() =>
          envDigestOf({
            file: '/rogo-byte-identity/absent/.env',
            envPath: null,
            envPathRefused: `outside the worktree: ${NON_ASCII}`,
            maskKeys: [],
          }),
        ),
        emptyFile: await attempt(() =>
          envDigestOf({ file: '/dev/null', envPath: 'apps/api/.env', maskKeys: ['B', 'a'] }),
        ),
      }),
    },
    {
      id: id(
        'change-requests/infrastructure/git/ChildProcessVerificationRunner.ts',
        'declaredInputsDigest',
      ),
      run: () => {
        const declaredInputsDigest = extractFunction<
          (root: string, globs: readonly string[]) => Promise<string>
        >(
          src('change-requests/infrastructure/git/ChildProcessVerificationRunner.ts'),
          'declaredInputsDigest',
          { getLogger: silentLogger, sha256 },
        );
        return withTree(
          TREE,
          async (root) => ({
            none: await attempt(() => declaredInputsDigest(root, [])),
            txt: await attempt(() => declaredInputsDigest(root, ['**/*.txt'])),
            everything: await attempt(() => declaredInputsDigest(root, ['**/*'])),
            nothingMatches: await attempt(() => declaredInputsDigest(root, ['*.nothing'])),
          }),
          { link: 'a.txt' },
        );
      },
    },
    {
      id: id('platform/core/agent-approvals/ApprovalService.ts', 'approvalDedupeKey'),
      run: () =>
        over<Parameters<typeof approvalDedupeKey>[0]>(
          {
            plain: {
              requestedBy: 'auth0|person',
              tool: 'cancel_cr',
              subject: { kind: 'changeRequest', id: 'cr-1' },
              args: { reason: 'stale' },
              facts: {},
            } as unknown as Parameters<typeof approvalDedupeKey>[0],
            nested: {
              requestedBy: 'system:ops',
              tool: 'redo_from_step',
              subject: { kind: 'changeRequest', id: 'cr-2' },
              args: nestedValue(),
              facts: { z: 1, B: NON_ASCII, a: [undefined, 2] },
            } as unknown as Parameters<typeof approvalDedupeKey>[0],
          },
          (call) => approvalDedupeKey(call),
        ),
    },
    {
      id: id('run-insights/core/run-analysis/domain/finding.ts', 'findingFingerprint'),
      run: () =>
        over<[string, Parameters<typeof findingFingerprint>[1]]>(
          {
            plain: [
              'documents.unanswered@2',
              {
                category: 'documents',
                target: 'run',
                severity: 'warn',
                title: 'x',
                evidence: [],
              } as unknown as Parameters<typeof findingFingerprint>[1],
            ],
            keyed: [
              'Tools.Refused',
              {
                category: 'Tool Calls',
                target: 'step',
                step: 'release_planner',
                key: `--${NON_ASCII}--`,
                severity: 'error',
                title: 'y',
                evidence: [],
              } as unknown as Parameters<typeof findingFingerprint>[1],
            ],
          },
          ([check, draft]) => findingFingerprint(check, draft),
        ),
    },
    {
      id: id('shared/core/ports/__fakes__/FakeGitService.ts', 'originSha'),
      run: () => {
        const originSha = extractFunction<(repoId: string, branch: string, n: number) => string>(
          src('shared/core/ports/__fakes__/FakeGitService.ts'),
          'originSha',
          { shortDigest },
        );
        return over<[string, string, number]>(
          { first: ['repo-1', 'main', 0], nonAscii: ['repo-1', `feature/${NON_ASCII}`, 3] },
          ([repoId, branch, n]) => originSha(repoId, branch, n),
        );
      },
    },
    {
      id: id('platform/core/audit/AuditingCrStateProjection.ts', 'AuditingCrStateProjection.emit'),
      run: async () => {
        const emitted: Record<string, unknown>[] = [];
        const Projection = extractFunction<AnyFn>(
          src('platform/core/audit/AuditingCrStateProjection.ts'),
          'AuditingCrStateProjection',
          {
            emitAudit: (event: { payload: Record<string, unknown> }) => emitted.push(event.payload),
            crLogger: silentLogger,
            systemText,
            shortDigest,
          },
        ) as unknown as new (
          inner: unknown,
          scope: () => unknown,
        ) => { emit(write: unknown): Promise<void> };
        const projection = new Projection({}, () => ({ resolve: () => Promise.resolve(null) }));
        const out: [string, string][] = [];
        for (const [label, title] of Object.entries(TEXTS)) {
          emitted.length = 0;
          await projection.emit({
            outcome: 'applied',
            title,
            projection: { state: { crId: 'cr-1' } },
            event: { eventId: 'evt-1', data: { fromStatus: 'draft', toStatus: 'running' } },
          });
          out.push([label, show(emitted[0]?.['titleDigest'])]);
        }
        return Object.fromEntries(out);
      },
    },
    {
      // One-cr-store 6.6: the evidence's id and digest moved from `PrismaCrEvidence.save` into the
      // store-backed port, the same bytes; the content is the blob's (its canonical JSON).
      id: id('change-requests/core/state/cr-store-evidence.ts', 'CrStoreEvidence.save'),
      run: async () => {
        const memory = createInMemoryStore();
        ensureCrRow(memory, 'cr-1', 2);
        const evidence = new TestCrEvidence(memory, () => new Date('2026-10-29T12:00:00.000Z'));
        const out: [string, string][] = [];
        for (const [label, key, payload] of [
          ['empty', 'design', {}],
          ['nested', `design:${NON_ASCII}`, nestedValue()],
        ] as const) {
          const saved = await evidence.save({
            changeRequestId: 'cr-1',
            generation: 2,
            key,
            kind: 'design',
            payload,
          });
          const row = fakeCrEvidenceRows(memory).get(saved.id);
          out.push([
            label,
            show({ id: saved.id, contentHash: row?.digest, payload: row?.payload }),
          ]);
        }
        return Object.fromEntries(out);
      },
    },
    {
      id: id('change-requests/infrastructure/seeds/SourceFingerprints.ts', 'hashPaths'),
      run: () =>
        withTree(TREE, async (root) => ({
          nothing: await attempt(() => hashPaths(root, [])),
          oneFile: await attempt(() => hashPaths(root, ['a.txt'])),
          folders: await attempt(() =>
            hashPaths(root, ['dir', 'Риски.md', 'missing', 'empty.txt']),
          ),
          root: await attempt(() => hashPaths(root, ['.'])),
        })),
    },
    {
      id: id('change-requests/infrastructure/seeds/SourceFingerprints.ts', 'hashText'),
      run: () => over(TEXTS, (text) => hashText(text)),
    },
    {
      id: id('change-requests/infrastructure/seeds/SourceFingerprints.ts', 'hashDocuments'),
      run: () =>
        over<{ path: string; content: string }[]>(
          {
            none: [],
            unsorted: [
              { path: 'b.md', content: TEXTS.crlf },
              { path: 'a.md', content: NON_ASCII },
              { path: 'B.md', content: '' },
            ],
          },
          (docs) => hashDocuments(docs),
        ),
    },
    {
      // Moved to `content-digest.ts` (plan-review-on-the-shared-doer-reviewer-base 3.3); the row
      // keeps its key, and its bytes must not change.
      id: id('change-requests/core/review-protocol/revise-run.ts', 'payloadDigest'),
      run: () => over(jsonValues(), (value) => payloadDigest(value)),
    },
    {
      id: id(
        'change-requests/infrastructure/agents/execution/prompt-resolver.ts',
        'PromptResolver.resolveWithMeta',
      ),
      run: () =>
        withTree(
          {
            'planner.md': `# Plan {crTitle}\r\n\r\nCR {crNumber} in {repositoryName}: ${NON_ASCII}\n`,
          },
          async (root) => {
            const Resolver = extractFunction<AnyFn>(
              src('change-requests/infrastructure/agents/execution/prompt-resolver.ts'),
              'PromptResolver',
              {
                getActivityCatalog: () => ({
                  findByType: () =>
                    Promise.resolve({ promptTemplatePath: '_docs/prompts/planner.md' }),
                }),
                getLogger: silentLogger,
                headings,
                splitLines,
                activityLeadBlocks: () => [],
                activityPromptBlocks: () => [],
                getStructuredContract: () => {
                  throw new Error('no contract in this row');
                },
                toolWireName: (server: string, tool: string) => `mcp__${server}__${tool}`,
                shortDigest,
                testSelectionText,
              },
            ) as unknown as new (
              promptRoot: string,
            ) => {
              resolveWithMeta(type: string, context: unknown): Promise<{ promptHash: string }>;
            };
            const context = {
              worktreePath: path.join(root, 'no-worktree'),
              changeRequestNumber: 12,
              changeRequestTitle: NON_ASCII,
              repositoryName: 'rogo-mvp-test',
              structuredContract: null,
              documents: null,
            };
            const meta = await new Resolver(root).resolveWithMeta(
              'release_planner_fixture',
              context,
            );
            return meta.promptHash;
          },
        ),
    },
    {
      id: id('change-requests/infrastructure/agents/execution/prompt-resolver.ts', 'gitBlobSha'),
      run: () => {
        const gitBlobSha = extractFunction<(content: string) => string>(
          src('change-requests/infrastructure/agents/execution/prompt-resolver.ts'),
          'gitBlobSha',
        );
        return over(TEXTS, (text) => gitBlobSha(text));
      },
    },
    {
      id: id('change-requests/features/control.ts', 'grantGateBudget'),
      run: async () => {
        const inputs: { source: { id: string } }[] = [];
        const grantGateBudget = extractFunction<
          (crId: string, request: unknown, by: string) => Promise<unknown>
        >(src('change-requests/features/control.ts'), 'grantGateBudget', {
          getCrStateReader: () => ({
            read: () =>
              Promise.resolve({
                state: {
                  generation: 3,
                  park: {
                    id: 'park-1',
                    stepKey: 'release_plan',
                    cycle: 2,
                    kind: 'exhausted',
                    exhaustedBudget: 'review',
                  },
                  gates: { release_plan: { roundAllowance: 4, checkAllowance: 2 } },
                },
              }),
          }),
          CrNotControllableError,
          assertWorkflowCanAct: () => Promise.resolve(),
          workflowIdFor,
          requireCrInput: (input: { source: { id: string } }) => {
            inputs.push(input);
            return Promise.resolve();
          },
          sha256,
        });
        const request = {
          expected: { generation: 3, parkId: 'park-1', stepKey: 'release_plan', cycle: 2 },
          budget: 'review',
          rounds: 2,
        };
        const out: [string, string][] = [];
        for (const [label, by] of [
          ['person', 'auth0|person'],
          ['nonAscii', NON_ASCII],
        ] as const) {
          inputs.length = 0;
          await grantGateBudget('cr-1', request, by);
          out.push([label, show(inputs[0]?.source.id)]);
        }
        return Object.fromEntries(out);
      },
    },
    {
      id: id('change-requests/core/decide/gate-ledger/items.ts', 'itemKey'),
      run: () =>
        over<[string | null, string]>(
          {
            noAnchor: [null, 'Add a test for the refusal.'],
            anchored: ['design.md#Risks', 'Add a test for the refusal.'],
            listItem: ['plan.yaml#P1.S5', '- Name   the   owner!!'],
            nfkc: ['ｄｅｓｉｇｎ', 'ﬁle ＡＢＣ.'],
            nonAscii: [NON_ASCII, NON_ASCII],
            crlf: ['', TEXTS.crlf],
            empty: ['', ''],
          },
          ([anchor, text]) => itemKey(anchor, text),
        ),
    },
    {
      id: id('change-requests/core/cr-intake/run.ts', 'workItemDigest'),
      run: () =>
        over<Parameters<typeof workItemDigest>[0]>(
          {
            noAttachments: {
              sections: [
                { label: 'Problem', text: NON_ASCII },
                { label: 'Outcome', text: TEXTS.crlf },
              ],
              doneWhen: [{ id: 'DW1', text: 'It works.' }],
              repositories: [{ id: 'repo-b' }, { id: 'repo-a' }],
              attachments: [],
            } as unknown as Parameters<typeof workItemDigest>[0],
            attachments: {
              sections: [{ label: 'Goal', text: 'one' }],
              doneWhen: [],
              repositories: [],
              attachments: [
                { id: 'att-2', sha256: 'b'.repeat(64) },
                { id: 'att-1', sha256: 'a'.repeat(64) },
              ],
            } as unknown as Parameters<typeof workItemDigest>[0],
          },
          (workItem) => workItemDigest(workItem),
        ),
    },
    {
      id: id('change-requests/core/state/control-inputs.ts', 'deliverCrInput'),
      run: async () => {
        const created: { input: { id: string } }[] = [];
        const deliverCrInput = extractFunction<(request: unknown) => Promise<unknown>>(
          src('change-requests/core/state/control-inputs.ts'),
          'deliverCrInput',
          {
            getCrControlInputs: () => ({
              findBySource: () => Promise.resolve(null),
              create: (row: { input: { id: string } }) => {
                created.push(row);
                return Promise.resolve(row);
              },
            }),
            deliverStoredCrInput: (row: { input: { id: string } }) =>
              Promise.resolve({ inputId: row.input.id }),
            getCrStateReader: () => ({ read: () => Promise.resolve(null) }),
            crStateInputSchema: { parse: (value: unknown) => value },
            currentStepKey: () => 'release_plan',
            canonicalJson: projectionCanonicalJson,
            CrNotControllableError,
            withRunContext: (_frame: unknown, fn: () => unknown) => fn(),
            getLogger: silentLogger,
            sha256,
          },
        );
        const state = {
          crId: 'cr-1',
          generation: 3,
          seq: 17,
          park: { id: 'park-1' },
          position: { cycle: 2 },
        };
        const out: [string, string][] = [];
        for (const [label, request] of [
          ['pause', { changeRequestId: 'cr-1', action: { kind: 'pause' }, projection: { state } }],
          [
            'sourced',
            {
              changeRequestId: 'cr-1',
              action: { kind: 'grant_rounds', budget: 'review', rounds: 2 },
              source: { kind: 'control', id: `grant-${NON_ASCII}` },
              data: { by: 'auth0|person', b: 1, a: 2 },
              projection: { state: { ...state, park: null } },
            },
          ],
        ] as const) {
          created.length = 0;
          await deliverCrInput(request);
          out.push([label, show(created[0]?.input.id)]);
        }
        return Object.fromEntries(out);
      },
    },
    {
      id: id('change-requests/features/agent-interface/conflict-tools.ts', 'digest'),
      run: () => {
        const digest = extractFunction<(text: string | null) => string | null>(
          src('change-requests/features/agent-interface/conflict-tools.ts'),
          'digest',
          { shortDigest },
        );
        return over<string | null>({ ...TEXTS, null: null }, (text) => digest(text));
      },
    },
    {
      id: id('change-requests/core/pipeline/redo/preview.ts', 'previewTokenOf'),
      run: () =>
        over<Parameters<typeof previewTokenOf>[0]>(
          {
            empty: {
              branch: { head: null, base: { sha: 'base-sha' } },
              records: [],
              phases: [],
              tickets: [],
            } as unknown as Parameters<typeof previewTokenOf>[0],
            moved: {
              branch: { head: 'head-sha', base: { sha: 'base-sha' } },
              records: [
                { id: 'rec-b', status: 'completed', deliveredSha: 'abc' },
                { id: 'rec-a', status: 'failed' },
              ],
              phases: [
                { row: { id: 'phase-2', status: 'done', commitSha: null } },
                { row: { id: 'phase-1', status: NON_ASCII, commitSha: 'def' } },
              ],
              tickets: [{ id: 'ticket-b' }, { id: 'ticket-a' }],
            } as unknown as Parameters<typeof previewTokenOf>[0],
          },
          (facts) => previewTokenOf(facts),
        ),
    },
    {
      id: id('change-requests/core/domain/check-fingerprint.ts', 'checkFingerprintKey'),
      run: () =>
        over<Parameters<typeof checkFingerprintKey>[0]>(
          {
            plain: {
              tree: 'tree-sha',
              settings: 'settings-digest',
              node: 'v24.21.0',
              platform: 'darwin-arm64',
              packageManager: 'pnpm',
              quickCommands: ['pnpm lint', 'pnpm test'],
              install: true,
              env: 'none',
              declared: '',
              worktree: 'ino:1:ctime:2',
            },
            nonAscii: {
              tree: NON_ASCII,
              settings: '',
              node: 'v24.21.0',
              platform: 'linux-x64',
              packageManager: 'npm',
              quickCommands: [],
              install: false,
              env: TEXTS.crlf,
              declared: 'declared',
              worktree: '',
            },
          },
          (parts) => checkFingerprintKey(parts),
        ),
    },
    {
      id: id('change-requests/core/domain/check-fingerprint.ts', 'verificationSettingsDigest'),
      run: () =>
        over<Record<string, unknown>>(
          {
            none: {},
            nullVerification: { verification: null },
            nested: { verification: nestedValue(), other: 'ignored' },
          },
          (settings) => verificationSettingsDigest(settings),
        ),
    },
    {
      id: id('change-requests/core/pipeline/in-flight/projected-designs.ts', 'archiveEvidenceId'),
      run: () => {
        const archiveEvidenceId = extractFunction<(crId: string) => string>(
          src('change-requests/core/pipeline/in-flight/projected-designs.ts'),
          'archiveEvidenceId',
        );
        return over({ uuid: '0b8f6a2e-6f5e-4a39-9d43-2d4b1f2f7c11', ...TEXTS }, (crId) =>
          archiveEvidenceId(crId),
        );
      },
    },
    {
      id: id('change-requests/core/domain/definition-snapshot.ts', 'hashDefinitions'),
      run: () =>
        over<Parameters<typeof hashDefinitions>[0]>(
          {
            empty: { cr: {}, phase: {} } as unknown as Parameters<typeof hashDefinitions>[0],
            nested: {
              phase: { steps: [{ key: 'b' }, { key: 'a', when: undefined }], version: 2 },
              cr: nestedValue(),
            } as unknown as Parameters<typeof hashDefinitions>[0],
          },
          (snapshot) => hashDefinitions(snapshot),
        ),
    },
    {
      id: id('change-requests/core/structured-contract/validation-record.ts', 'answerDigest'),
      run: () =>
        over<[string, ObligationAnswer]>(
          {
            noLocator: ['rule.a#1', { n: 1, status: 'holds' }],
            locator: ['rule.a#1', { n: 1, status: 'holds', locator: 'plan.yaml#P1.S5' }],
            furtherLocators: [
              'rule.a#1',
              {
                n: 1,
                status: 'holds',
                locator: 'plan.yaml#P1.S5',
                locators: ['plan.yaml#P1.S5', 'src/a.ts:12', `docs/${NON_ASCII}.md`],
              },
            ],
            nonAscii: [`${NON_ASCII}#2`, { n: 2, status: 'not_applicable', locator: TEXTS.crlf }],
          },
          ([obligationId, item]) => answerDigest(obligationId, item),
        ),
    },
    {
      id: id('change-requests/core/structured-contract/validation-record.ts', 'excerptDigest'),
      run: () => over(TEXTS, (text) => excerptDigest(text)),
    },
    {
      id: id(
        'change-requests/core/structured-contract/budget-continuation-evidence.ts',
        'digestOf',
      ),
      run: () => over(jsonValues(), (value) => budgetDigestOf(value)),
    },
    {
      id: id('change-requests/core/design-review/redline.ts', 'hashSection'),
      run: () => {
        const hashSection = extractFunction<(title: string, body: string) => string>(
          src('change-requests/core/design-review/redline.ts'),
          'hashSection',
          { sha256 },
        );
        return over<[string, string]>(
          {
            empty: ['', ''],
            ascii: ['Approach', 'We keep the bytes.'],
            nonAscii: [NON_ASCII, NON_ASCII],
            crlf: ['Risks', TEXTS.crlf],
          },
          ([title, body]) => hashSection(title, body),
        );
      },
    },
    {
      // Each section's id, status and content hash, in order.
      id: id('change-requests/core/design-review/redline.ts', 'redlineDocuments'),
      run: () => {
        const current = {
          'design.md': `# Design\n\n## Approach\n\nKeep it.\n\n## ${NON_ASCII}\n\nТекст.\n\n\`\`\`ts\n## not a heading\n\`\`\`\n`,
          'risks.md': '## Risk register\r\n\r\n| a | b |\r\n',
        };
        const previous = {
          'design.md': '## Approach\n\nKeep it?\n',
          'gone.md': '## Gone\n\nOld.\n',
        };
        const listed = (sections: ReturnType<typeof redlineDocuments>): Record<string, string> =>
          Object.fromEntries(
            sections.map((section, index) => [
              String(index),
              `${section.id} ${section.status} ${section.contentHash}`,
            ]),
          );
        return {
          first: listed(redlineDocuments(current, null)),
          revised: listed(redlineDocuments(current, previous)),
        };
      },
    },
    {
      id: id(
        'change-requests/core/structured-contract/completion/document-script-check.ts',
        'digestOf',
      ),
      run: () => {
        const digestOf = extractFunction<(text: string) => string>(
          src('change-requests/core/structured-contract/completion/document-script-check.ts'),
          'digestOf',
          { shortDigest },
        );
        return over(TEXTS, (text) => digestOf(text));
      },
    },
    {
      id: id(
        'change-requests/core/structured-contract/completion/document-script-check.ts',
        'workRevisionOf',
      ),
      run: async () => {
        const answering = {
          citablePaths: () => [
            { path: './docs/design.md', content: NON_ASCII },
            { path: String.raw`src\b.ts` },
            { path: 'src/a.ts/' },
          ],
          removedPaths: () => ['old.ts', `${NON_ASCII}.md`],
        } as unknown as Parameters<typeof workRevisionOf>[0];
        return {
          read: await attempt(() => workRevisionOf(answering, {}, {}, readsWith('not_a_file'))),
          unreadable: await attempt(() =>
            workRevisionOf(answering, {}, {}, readsWith('unreadable')),
          ),
          overCap: await attempt(() =>
            workRevisionOf(answering, {}, {}, readsWith('over_file_cap')),
          ),
        };
      },
    },
    {
      id: id('change-requests/core/deliverables/document-revision.ts', 'documentRevisionIdentity'),
      run: () =>
        over<[string, string | null, string, string, string | null | undefined]>(
          {
            legacy: [
              'cr-1',
              'rec-1',
              '_rogo/change-requests/CR-1-x/design.md',
              TEXTS.ascii,
              undefined,
            ],
            noRecord: ['cr-1', null, 'docs/Риски.md', NON_ASCII, null],
            intent: ['cr-1', null, 'docs/a.md', TEXTS.crlf, 'intent-1'],
            empty: ['', null, '', '', ''],
          },
          ([crId, recordId, docPath, content, intent]) =>
            documentRevisionIdentity(crId, recordId, docPath, content, intent),
        ),
    },
    {
      id: id('change-requests/core/deliverables/retention.ts', 'CrDocumentRetention.capture'),
      run: async () => {
        const prefix = '_rogo/change-requests/CR-7-keep-bytes/';
        const saved: string[] = [];
        const retentionWith = (history: readonly { id: string }[]) =>
          new CrDocumentRetention({
            git: {
              worktreeExists: () => Promise.resolve(true),
              resolveWorktreePath: () => Promise.resolve('/data/worktrees/cr-7'),
              listWorktreeFiles: () => Promise.resolve([`${prefix}design.md`]),
              readFile: () => Promise.resolve(NON_ASCII),
            },
            documents: {
              latest: () => Promise.resolve(null),
              history: () => Promise.resolve(history),
              save: (...args: string[]) => {
                saved.push(args.at(4) ?? '<none>');
                return Promise.resolve();
              },
            },
            changeRequests: {
              findById: () =>
                Promise.resolve({
                  id: 'cr-7',
                  repositoryId: 'repo-1',
                  crNumber: 7,
                  slug: 'keep-bytes',
                }),
            },
          } as unknown as ConstructorParameters<typeof CrDocumentRetention>[0]);
        const out: [string, string][] = [];
        for (const [label, history] of [
          ['firstCapture', []],
          ['afterRevision', [{ id: 'rev-1' }, { id: 'rev-2' }]],
        ] as const) {
          saved.length = 0;
          await retentionWith(history).capture('cr-7');
          out.push([label, show(saved[0])]);
        }
        return Object.fromEntries(out);
      },
    },
    {
      id: id('shared/infrastructure/git/SimpleGitService.ts', 'refsDigest'),
      run: async () => {
        const refsDigest = extractFunction<(git: unknown) => Promise<string>>(
          src('shared/infrastructure/git/SimpleGitService.ts'),
          'refsDigest',
          { gitFallback, sha256 },
        );
        return {
          attached: await attempt(() => refsDigest(gitWith('refs/heads/main\n'))),
          detached: await attempt(() => refsDigest(gitWith(new Error('not a symbolic ref')))),
        };
      },
    },
    {
      id: id('work-tracking/core/attachments/attachments.ts', 'AttachmentsService.upload'),
      run: async () => {
        const created: { sha256: string }[] = [];
        const service = new AttachmentsService({
          retentionHours: 24,
          holder: 'holder-1',
          store: {
            create: (file: { sha256: string }) => {
              created.push(file);
              return Promise.resolve(file);
            },
          },
        } as unknown as ConstructorParameters<typeof AttachmentsService>[0]);
        const out: [string, string][] = [];
        for (const [label, text] of Object.entries(TEXTS)) {
          created.length = 0;
          const sha = await attempt(async () => {
            await service.upload(
              { kind: 'person', sub: 'auth0|person' },
              {
                customerId: 'customer-1',
                filename: 'notes.txt',
                contentType: 'text/plain',
                content: Buffer.from(text, 'utf8'),
              },
            );
            return created[0]?.sha256;
          });
          out.push([label, sha]);
        }
        return Object.fromEntries(out);
      },
    },
    {
      // The run's configHash: the hashed fields fixed here, not read off the catalog's profile.
      id: id(
        'agent-execution/infrastructure/agents/model-agent.ts',
        'ClaudeCodeHeadlessAgent.doExecute',
      ),
      run: async () => {
        const store = createInMemoryStore();
        const now = new Date('2026-10-29T12:00:00.000Z');
        store.activityRecords.set('record-1', {
          id: 'record-1',
          changeRequestId: 'cr-1',
          phaseId: null,
          activityType: 'prose_planner_fixture',
          agentId: null,
          status: 'running',
          attemptNumber: 1,
          maxAttempts: 3,
          inputData: null,
          outputData: null,
          errorMessage: null,
          correlationId: 'corr-1',
          startedAt: now,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
        });
        registerArtifactPersister(new FakeArtifactPersister(store));
        registerStepCommentService(new TestStepComments(store));
        registerAuditEmitter(new FakeAuditEmitter());
        registerSessionTracker(new FakeSessionTracker(store));
        registerActivityHeartbeat(new FakeActivityHeartbeat());
        try {
          const config: AgentConfig = {
            ...agentConfigFromProfile('headless-claude-sonnet-5-5', {
              id: 'agent-1',
              name: 'byte-identity',
              type: 'model',
            }),
            model: 'claude-sonnet-5-5',
            maxTurns: 40,
            maxBudgetUsd: 2.5,
            taskBudgetTokens: null,
            permissionMode: 'bypassPermissions',
            effort: 'high',
            fallbackEntryIds: [],
          };
          const runner = new FakeClaudeCodeRunner();
          runner.setHandler(() => Promise.resolve({ finalText: '# Plan\n\nDone.\n' }));
          const context: AgentContext = {
            correlationId: 'corr-1',
            activityType: 'prose_planner_fixture',
            activityRecordId: 'record-1',
            changeRequestId: 'cr-1',
            changeRequestNumber: 5,
            changeRequestTitle: 'Keep the bytes',
            changeRequestSlug: 'keep-the-bytes',
            changeRequestBranch: 'feature/cr-5-keep-the-bytes',
            repositoryId: 'repo-1',
            repositoryName: 'sample-repo',
            worktreePath: '/data/worktrees/cr-5',
            crDocsDir: '/data/worktrees/cr-5/_rogo/change-requests/CR-5-keep-the-bytes',
            activityRole: 'planner',
            activityOutputShape: 'document',
            structuredContract: null,
            files: { requirements: null, design: null, plan: null, phasePlan: null },
            stepKey: 'step-1/cycle-1',
            priorOutputs: {},
            stepParameters: {},
            decisionMemory: [],
            documents: null,
            reviewComments: [],
            history: '',
            phase: null,
            areas: null,
            agentConfig: config,
          };
          const result = await new ClaudeCodeHeadlessAgent(
            config,
            new FakePromptResolver(),
            runner,
          ).execute(context);
          return show(result.session?.configHash);
        } finally {
          resetArtifactPersister();
          resetStepCommentService();
          resetAuditEmitter();
          resetSessionTracker();
          resetActivityHeartbeat();
        }
      },
    },
  ];

  const baseline = storedBaseline('digests');

  describe('byte identity — digests', () => {
    afterAll(() => {
      baseline.flush(rows);
    });

    it('names each row once, and every stored row has its row', () => {
      const { ids, stored } = baseline.idsOf(rows);
      expect(new Set(ids).size).toBe(ids.length);
      expect(stored).toEqual(ids);
    });

    it.each(rows)('$id', async (row) => {
      const { actual, stored } = await baseline.outputOf(row);
      expect(actual).toEqual(stored);
    });
  });
}

// ── ids ──────────────────────────────────────────────────────────────────────────────────────

// BASELINE — _plans/one-citation-reader-and-shared-helpers.md, Phase 0, step 0.3: the stored
// slugs and the deterministic UUIDs, on fixed inputs, kept in test/fixtures/byte-identity/ids.json.
// Phase 6.6 moves the slug copies onto `primitives`' `slug` (each keeping its own fallback:
// `unnamed`, `cr`, `answer`, `trace`, `''`), keeps `PrismaChangeRequestService`'s and
// `transcript-files.ts`' as documented exceptions, and merges the two UUIDs into one helper taking
// the namespace as a parameter. A row whose site moves switches its `run`, and its bytes must not
// change: they name clone paths, worktree folders, decision files (`q-<slug>`), agent names, spec
// files, activity records and session keys. A changed row is a bug unless the phase lists it.
// `ROGO_BASELINE_WRITE=1` rewrites the file. (The web's `DispositionBar.tsx` slug is pinned on
// the web side.) Done in 6.6: `on-approval.ts` and `agent-name.ts` call `slug` with their
// fallbacks, and `session-key.ts`' uuid is `shared/core/domain/name-based-uuid.ts` under its
// namespace; their rows call those.
{
  const SRC = 'apps/api/src';
  const id = (file: string, fn: string): string => `${SRC}/${file}:${fn}`;

  // The absolute path of a source file, for `extractFunction`.
  const src = (file: string): string =>
    fileURLToPath(new URL(`../../../src/${file}`, import.meta.url));

  const UUID_NAMES = {
    ...TEXTS,
    workflow: 'cr-0b8f6a2e-6f5e-4a39-9d43-2d4b1f2f7c11/12',
    generation: 'cr-0b8f6a2e-6f5e-4a39-9d43-2d4b1f2f7c11~g2~e3/12',
  };

  const rows: Row[] = [
    // ── slugs ──
    {
      id: id('shared/core/domain/slug.ts', 'slugify'),
      run: () => over(SLUG_INPUTS, (text) => slugify(text)),
    },
    {
      id: id('shared/core/domain/slug.ts', 'composeClonePath'),
      run: () =>
        over<[string, string, string]>(
          {
            plain: ['Shyfox', 'Rogo', 'rogo-mvp-test'],
            punctuation: ['Shyfox AI, LLC', 'Rogo / Rails', '--rogo_mvp--'],
            nonAscii: [NON_ASCII, 'Café', 'Риски'],
            empty: ['', '', ''],
          },
          ([customer, product, repo]) => composeClonePath(customer, product, repo),
        ),
    },
    {
      id: id('change-requests/infrastructure/data/prisma/PrismaChangeRequestService.ts', 'slugify'),
      run: () => {
        const prismaSlugify = extractFunction<(text: string) => string>(
          src('change-requests/infrastructure/data/prisma/PrismaChangeRequestService.ts'),
          'slugify',
        );
        return over(SLUG_INPUTS, (text) => prismaSlugify(text));
      },
    },
    {
      id: id('shared/core/ports/__fakes__/FakeChangeRequestService.ts', 'slugify'),
      run: () => over(SLUG_INPUTS, (text) => fakeServiceSlugify(text)),
    },
    {
      id: id(
        'agent-execution/infrastructure/agents/harnesses/claude-code/transcript-files.ts',
        'claudeProjectSlug',
      ),
      run: () =>
        over(
          {
            plain: '/data/worktrees/cr-12',
            spaces: '/Users/me/My Project/rogo_mvp.v2',
            nonAscii: `/data/${NON_ASCII}`,
            empty: '',
            // Past 200 characters: cut, then the SDK's base-36 hash of the path.
            long: `/data/${'segment-'.repeat(30)}end`,
            longNonAscii: `/data/${'Риски-'.repeat(40)}`,
          },
          (dir) => claudeProjectSlug(dir),
        ),
    },
    {
      id: id('governance/core/design-decision-driven-governance/on-approval.ts', 'slugify'),
      run: () => over(SLUG_INPUTS, (text) => slug(text, { fallback: 'answer' })),
    },
    {
      // The stored decision: `q-<slug>`, falling back to `q-answer`.
      id: id(
        'governance/core/design-decision-driven-governance/on-approval.ts',
        'answeredQuestionDecisions',
      ),
      run: () => {
        const answeredQuestionDecisions = extractFunction<
          (outputData: unknown) => { slug: string; title: string }[]
        >(
          src('governance/core/design-decision-driven-governance/on-approval.ts'),
          'answeredQuestionDecisions',
          {
            storedDesignReviewVerdictSchema: {
              safeParse: (value: unknown) => ({ success: true, data: value }),
            },
            slug,
            readReviewerVerdict,
          },
        );
        const decisions = answeredQuestionDecisions({
          structuredVerdict: {
            mustAnswer: Object.values(SLUG_INPUTS).map((questionId) => ({
              questionId,
              answer: ['Yes.', NON_ASCII],
            })),
          },
        });
        return Object.fromEntries(
          Object.keys(SLUG_INPUTS).map((label, index) => {
            const decision = decisions.at(index);
            return [label, show({ slug: decision?.slug, title: decision?.title })];
          }),
        );
      },
    },
    {
      id: id('agent-execution/core/domain/agent-name.ts', 'slugify'),
      run: () => over(SLUG_INPUTS, (text) => slug(text, { fallback: '' })),
    },
    {
      id: id('agent-execution/core/domain/agent-name.ts', 'modelWord'),
      run: () =>
        over<[string, string | null, string | null]>(
          {
            bare: ['claude-sonnet-5-5', null, null],
            routed: ['splash/qwen3.8:32b', null, null],
            labelled: ['claude-opus-5-5', 'Opus 5.5 (1M)', 'anthropic'],
            labelWithProvider: ['x', 'Anthropic Opus', 'anthropic'],
            nonAscii: ['m', NON_ASCII, 'Риски'],
            emptyLabel: ['m', '', null],
          },
          ([model, label, provider]) => modelWord(model, label, provider),
        ),
    },
    {
      id: id(
        'change-requests/features/regression-pipeline/generateRegressionTest.ts',
        'regressionSpecFileName',
      ),
      run: () => {
        const traces: Record<string, Pick<CrTrace, 'crId' | 'crNumber' | 'slug'>> = {
          noSlug: { crId: 'cr-uuid-1', crNumber: 12, slug: null },
          noNumber: { crId: 'cr-uuid-2', crNumber: null, slug: 'keep-the-bytes' },
        };
        for (const [label, slug] of Object.entries(SLUG_INPUTS)) {
          traces[`slug.${label}`] = { crId: 'cr-uuid-3', crNumber: 7, slug };
        }
        return over(traces, (trace) => regressionSpecFileName(trace as CrTrace));
      },
    },
    // ── deterministic UUIDs ──
    {
      id: id('change-requests/infrastructure/temporal/activity-record-id.ts', 'deterministicUuid'),
      run: () => over(UUID_NAMES, (name) => deterministicUuid(name)),
    },
    {
      id: id(
        'change-requests/infrastructure/temporal/activity-record-id.ts',
        'activityRecordIdFor',
      ),
      run: () =>
        over<[Parameters<typeof activityRecordIdFor>[0], number | undefined, number | undefined]>(
          {
            first: [
              { activityId: '12', workflowExecution: { workflowId: 'cr-1' } },
              undefined,
              undefined,
            ],
            generation: [
              { activityId: '12', workflowExecution: { workflowId: 'cr-1' } },
              2,
              undefined,
            ],
            epoch: [{ activityId: '12', workflowExecution: { workflowId: 'cr-1' } }, 2, 3],
            epochOnly: [
              { activityId: '12', workflowExecution: { workflowId: 'cr-1' } },
              undefined,
              3,
            ],
            noWorkflow: [{ activityId: '12' }, undefined, undefined],
            nonAscii: [{ activityId: NON_ASCII, workflowExecution: { workflowId: 'cr-2' } }, 0, 0],
          },
          ([info, generation, epoch]) => activityRecordIdFor(info, generation, epoch),
        ),
    },
    {
      id: id('agent-execution/core/domain/session-key.ts', 'nameBasedUuid'),
      run: () => over(UUID_NAMES, (name) => nameBasedUuid('rogo:session-step\0', name)),
    },
    {
      id: id('agent-execution/core/domain/session-key.ts', 'stepSessionKey'),
      run: () =>
        over<Parameters<typeof stepSessionKey>[0]>(
          {
            noCycle: { changeRequestId: 'cr-1', stepId: 'release_planner', cycle: null },
            cycleOne: { changeRequestId: 'cr-1', stepId: 'release_planner', cycle: 1 },
            cycleTwo: { changeRequestId: 'cr-1', stepId: 'p1/developer/member-2', cycle: 2 },
            nonAscii: { changeRequestId: NON_ASCII, stepId: TEXTS.crlf, cycle: 3 },
          },
          (seat) => stepSessionKey(seat),
        ),
    },
  ];

  const baseline = storedBaseline('ids');

  describe('byte identity — ids', () => {
    afterAll(() => {
      baseline.flush(rows);
    });

    it('names each row once, and every stored row has its row', () => {
      const { ids, stored } = baseline.idsOf(rows);
      expect(new Set(ids).size).toBe(ids.length);
      expect(stored).toEqual(ids);
    });

    it.each(rows)('$id', async (row) => {
      const { actual, stored } = await baseline.outputOf(row);
      expect(actual).toEqual(stored);
    });
  });
}

// ── issue-text ───────────────────────────────────────────────────────────────────────────────

// BASELINE — _plans/one-citation-reader-and-shared-helpers.md, Phase 0, step 0.3: schema issues
// as text — `schemaIssuesOf` and every copy that writes a zod issue as `path: message` (or as a
// `{ field, message }` / `{ path, code }` record) — on one fixed issue set, kept in
// test/fixtures/byte-identity/issue-text.json. The copies differ in their root label (`''`,
// `(root)`, `$`, `changes`, `(the value)`), separator, prefix and cap (3, 5, 8, 50, the first,
// all); the fixed sets (rows.ts `ISSUE_SETS`: a root issue, a field, a nested index, non-ASCII and
// a CRLF message; the same past every cap, sixty in all; the set without its root issue) tell them
// apart. Phase 6.4 moved the copies onto `@rogo/api-schemas`' shared reader — `schemaIssuesOf`,
// `schemaIssueLines`, `schemaIssueList` and `schemaIssuePath`, each site passing its own separator,
// cap, root label, prefix and tail: refusal text a model acts on stays byte-identical, and a
// changed row is a bug unless the phase lists it. A site cut out of its file is handed the shared
// reader through `provide`, so its row still pins the options the site passes; `model-reply.ts`'s
// own copy is gone, and its row runs the shared helper with `REPLY_ISSUE_TEXT`.
// `ROGO_BASELINE_WRITE=1` rewrites the file.
//
// Each copy runs through its own function: the schema it parses with is replaced (through
// `extractFunction`'s `provide`, or the parameter it already takes) by one that refuses with
// exactly the fixed issues, so the row pins the copy's formatting, not a schema's wording.
// `env.ts` formats at module load and exits: its row runs in a child process, in
// `byte-identity-issue-text-env.process.spec.ts` (stored in issue-text-env.json), out of the gate.
{
  const API = 'apps/api/src';
  const id = (file: string, fn: string): string => `${API}/${file}:${fn}`;

  // A cut-out function, called with whatever its row hands it.
  type Loose = (...args: readonly unknown[]) => unknown;
  // A function of `file` (relative to the repo root), cut out and run as it is.
  const cut = (
    file: string,
    name: string,
    provide: Readonly<Record<string, unknown>> = {},
  ): Loose =>
    extractFunction<Loose>(
      fileURLToPath(new URL(`../../../../../${file}`, import.meta.url)),
      name,
      provide,
    );
  const apiFn = (
    file: string,
    name: string,
    provide: Readonly<Record<string, unknown>> = {},
  ): Loose => cut(`${API}/${file}`, name, provide);

  const noop = (): undefined => undefined;
  const nothingRead = (): null => null;
  // Reached by a cut-out function after the refusal its row pins, so never called.
  const notReached = (): never => {
    throw new Error('not reached: the row ends at its refusal');
  };

  // What `fn` threw, with the fields a refusal carries; what it returned when it did not throw.
  async function thrown(fn: () => unknown): Promise<string> {
    try {
      return show({ returned: await fn() });
    } catch (error: unknown) {
      if (isExtractionFailure(error)) throw error;
      if (!(error instanceof Error)) return show({ thrown: error });
      const fields = error as Error & {
        code?: unknown;
        statusCode?: unknown;
        details?: unknown;
        refusal?: unknown;
      };
      return show({
        name: error.name,
        message: error.message,
        code: fields.code,
        statusCode: fields.statusCode,
        details: fields.details,
        refusal: fields.refusal,
      });
    }
  }

  // Every row runs over both fixed issue sets.
  const overIssues = (run: (issues: readonly FixedIssue[]) => unknown) => over(ISSUE_SETS, run);

  const rows: Row[] = [
    {
      id: id('shared/core/domain/model-reply.ts', 'schemaIssuesOf'),
      run: async () => ({
        ...(await overIssues((issues) => schemaIssuesOf(zodErrorOf(issues), REPLY_ISSUE_TEXT))),
        none: schemaIssuesOf(new z.ZodError([]), REPLY_ISSUE_TEXT),
      }),
    },
    {
      id: id('shared/core/domain/model-reply.ts', 'readJsonReply'),
      run: () =>
        overIssues((issues) =>
          readJsonReply('{"a": 1}', issuesSchema(issues), { mode: 'first_object' }),
        ),
    },
    {
      id: id(
        'platform/infrastructure/data/disk/deployment/FsDeploymentSnapshotReader.ts',
        'parseSnapshot',
      ),
      run: () => {
        return overIssues((issues) =>
          apiFn(
            'platform/infrastructure/data/disk/deployment/FsDeploymentSnapshotReader.ts',
            'parseSnapshot',
            {
              snapshotSchema: issuesSchema(issues),
              toRow: () => null,
              errorMessage,
              schemaIssueLines,
            },
          )('{}'),
        );
      },
    },
    {
      id: id('governance/core/document-driven-governance/compile.ts', 'parseDocumentSource'),
      run: () =>
        overIssues((issues) => {
          const warnings: string[] = [];
          apiFn('governance/core/document-driven-governance/compile.ts', 'parseDocumentSource', {
            documentFrontmatterSchema: issuesSchema(issues),
            parseYaml,
            splitFrontmatter,
            splitLines,
            section,
            headings,
            lineWindow,
            bindingStatement: () => '',
            documentDigest: () => '',
            errorMessage,
            schemaIssuesOf,
          })('_rogo/rules/a.md', '---\nid: rule.a\n---\n\nBody.\n', warnings);
          return warnings;
        }),
    },
    {
      id: id('governance/core/design-decision-driven-governance/compile.ts', 'parseDecisionSource'),
      run: () =>
        overIssues((issues) => {
          const warnings: string[] = [];
          apiFn(
            'governance/core/design-decision-driven-governance/compile.ts',
            'parseDecisionSource',
            {
              decisionFrontmatterSchema: issuesSchema(issues),
              parseYaml,
              errorMessage,
              schemaIssuesOf,
              splitFrontmatter,
              headings,
              lineWindow,
              sectionSlug,
            },
          )('_rogo/decisions/q-a.md', '---\nid: q-a\n---\n\n## Context\n\nC.\n', warnings);
          return warnings;
        }),
    },
    {
      id: id('governance/core/document-driven-governance/vocabulary.ts', 'loadConcernVocabulary'),
      run: () =>
        overIssues(async (issues) => {
          const load = apiFn(
            'governance/core/document-driven-governance/vocabulary.ts',
            'loadConcernVocabulary',
            {
              readFile: () => Promise.resolve('concerns: [x]\n'),
              rogoConfigSchema: issuesSchema(issues),
              DEFAULT_DOCUMENTS_CONFIG,
              parseYaml,
              nullOnReadFailure: () => nothingRead,
              errorMessage,
              schemaIssuesOf,
            },
          );
          return ((await load('/worktree')) as { warnings: string[] }).warnings;
        }),
    },
    {
      id: id('governance/core/code-map-driven-governance/area-map.ts', 'describeIssues'),
      run: () =>
        overIssues((issues) =>
          apiFn('governance/core/code-map-driven-governance/area-map.ts', 'describeIssues', {
            schemaIssuesOf,
          })(zodErrorOf(issues).issues),
        ),
    },
    {
      id: id('governance/core/code-map-driven-governance/promote-map.ts', 'parseWith'),
      run: () =>
        overIssues((issues) =>
          apiFn('governance/core/code-map-driven-governance/promote-map.ts', 'parseWith', {
            parseYaml,
            errorMessage,
            schemaIssuesOf,
          })('a: 1\n', issuesSchema(issues), false),
        ),
    },
    {
      id: 'packages/api-schemas/src/change-requests/design/wireframe-fence.ts:parseWireframeFence',
      run: () =>
        overIssues((issues) =>
          cut(
            'packages/api-schemas/src/change-requests/design/wireframe-fence.ts',
            'parseWireframeFence',
            { wireframeViewSchema: issuesSchema(issues), schemaIssuesOf },
          )('{"title": "x"}'),
        ),
    },
    {
      id: id('work-tracking/core/target-chat/proposals.ts', 'buildProposeTool'),
      run: () =>
        overIssues((issues) => {
          const tool = buildProposeTool({
            context: () => ({ state: {} }),
            target: { proposalSchema: () => issuesSchema(issues), seen: () => ({}) },
          } as unknown as Parameters<typeof buildProposeTool>[0]);
          return thrown(() =>
            tool.handler({ changes: {}, rationale: 'r' }, {} as Parameters<typeof tool.handler>[1]),
          );
        }),
    },
    {
      id: id('models/core/ask/ask-conversation.ts', 'check'),
      run: () =>
        overIssues((issues) =>
          apiFn('models/core/ask/ask-conversation.ts', 'check', { readJsonReply })(
            issuesSchema(issues),
            '{"a": 1}',
          ),
        ),
    },
    {
      id: id('change-requests/core/structured-contract/engine.ts', 'reviseRefused'),
      run: () =>
        overIssues((issues) => {
          const outcome = apiFn(
            'change-requests/core/structured-contract/engine.ts',
            'reviseRefused',
            { recordDecision: noop, schemaIssuesOf },
          )(
            {},
            {},
            { id: 'release_plan@1', activityType: 'release_planner', submitTool: 'submit_plan' },
            { kind: 'invalid', issues: zodErrorOf(issues).issues },
          );
          return (outcome as { message: string }).message;
        }),
    },
    {
      id: id('change-requests/core/structured-contract/engine.ts', 'judgeDisposition'),
      run: () =>
        overIssues((issues) =>
          apiFn('change-requests/core/structured-contract/engine.ts', 'judgeDisposition', {
            parseDisposition: () => ({ success: false, issues: zodErrorOf(issues).issues }),
            dispositionRefusal: () => null,
            schemaIssuesOf,
            readReviewerVerdict,
          })({}, { panelDisposition: () => ({}) }, {}, {}),
        ),
    },
    {
      id: id('change-requests/core/structured-contract/build-config.ts', 'denialReason'),
      run: async () => {
        const shaped = z.object({
          title: z.string(),
          items: z.array(z.object({ id: z.string() })),
        });
        const parsed = shaped.safeParse({ title: 3, items: [{}] });
        return {
          ...(await overIssues((issues) => denialReason('submit_plan', zodErrorOf(issues).issues))),
          withSchema: parsed.success
            ? ''
            : denialReason('submit_plan', parsed.error.issues, shaped),
        };
      },
    },
    {
      // The submit gate's refusal: the denial the model is shown and the `{ path, code }` record kept.
      id: id('change-requests/core/structured-contract/build-config.ts', 'gateSubmit'),
      run: () =>
        overIssues(async (issues) => {
          const recorded: unknown[] = [];
          const tool = gateSubmit(
            {
              name: 'submit_plan',
              description: 'Submit.',
              inputSchema: {},
              handler: () => Promise.resolve({ content: [] }),
            },
            {
              id: 'release_plan@1',
              submitTool: 'submit_plan',
              schema: issuesSchema(issues),
            } as unknown as Parameters<typeof gateSubmit>[1],
            {},
            (rejection, reason) => {
              recorded.push({ rejection, reason });
              return Promise.resolve();
            },
          );
          const denial = await thrown(() =>
            tool.handler({ title: 'x' }, {} as Parameters<typeof tool.handler>[1]),
          );
          return { denial, recorded: show(recorded) };
        }),
    },
    {
      // A revise envelope whose merge fails its own shape: the same `{ path, code }` record.
      id: id('change-requests/core/structured-contract/build-config.ts', 'mergedSubmission'),
      run: () =>
        overIssues(async (issues) => {
          const recorded: unknown[] = [];
          // Keep the historical row: the shared evaluator now returns the merge's schema
          // failure to the live submit boundary, which must preserve this denial and record.
          const submit = apiFn(
            'change-requests/core/structured-contract/build-config.ts',
            'gateSubmit',
            {
              evaluateSubmission: () =>
                Promise.resolve({
                  kind: 'schema',
                  issues: zodErrorOf(issues).issues,
                  merged: false,
                  mergeFailure: true,
                }),
              logSubmitDecided: noop,
              gateRejectionOf: notReached,
              splitDisposition: notReached,
              parseDisposition: notReached,
              withDispositionHint: notReached,
              denialReason,
              uniqueCodes,
              ToolCallRefusedError,
              schemaIssuePath,
            },
          )(
            { name: 'submit_plan', handler: notReached },
            { submitTool: 'submit_plan', schema: z.object({}) },
            {},
            (r: unknown, reason: string) => {
              recorded.push({ rejection: r, reason });
              return Promise.resolve();
            },
          );
          const denial = await thrown(() => (submit as { handler: Loose }).handler({}, {}));
          return { denial, recorded: show(recorded) };
        }),
    },
    {
      id: id('change-requests/core/activities/detailed-design/consolidate.ts', 'readDetail'),
      run: () =>
        overIssues((issues) =>
          thrown(() =>
            apiFn('change-requests/core/activities/detailed-design/consolidate.ts', 'readDetail', {
              detailReadSchema: issuesSchema(issues),
              schemaIssuesOf,
            })({}),
          ),
        ),
    },
    {
      id: id('change-requests/core/activities/solution-design/consolidate.ts', 'readItems'),
      run: () =>
        overIssues((issues) =>
          thrown(() =>
            apiFn('change-requests/core/activities/solution-design/consolidate.ts', 'readItems', {
              itemsReadSchema: issuesSchema(issues),
              schemaIssuesOf,
            })({}),
          ),
        ),
    },
    {
      id: id('change-requests/core/deliverables/spec.ts', 'structuredSpec'),
      run: () =>
        overIssues((issues) => {
          const spec = apiFn('change-requests/core/deliverables/spec.ts', 'structuredSpec', {
            getStructuredContract: () => ({ schema: issuesSchema(issues) }),
            RESULT_JSON: 'result.json',
            bareSubmission,
            errorMessage,
            schemaIssueLines,
          })('release_plan@1');
          return (spec as { validate(content: string): unknown }).validate('{"a": 1}');
        }),
    },
    {
      id: id('change-requests/core/cr-intake/gate/proposal.ts', 'notesRule'),
      run: () =>
        overIssues((issues) =>
          notesRule(issuesSchema(issues))(
            { verdict: { outcome: 'proceed' }, notes: {} } as unknown as Parameters<
              ReturnType<typeof notesRule>
            >[0],
            {} as Parameters<ReturnType<typeof notesRule>>[1],
          ),
        ),
    },
    {
      // The first issue only.
      id: id('change-requests/core/decide/eval.ts', 'parseCorpus'),
      run: () =>
        overIssues((issues) =>
          thrown(() =>
            apiFn('change-requests/core/decide/eval.ts', 'parseCorpus', {
              headerSchema: z.unknown(),
              caseSchema: issuesSchema(issues),
              questionOf: () => null,
              caseProblem: () => null,
              schemaIssuePath,
              splitLines,
            })('{"purpose": "p", "questionVersion": 1}\n{"id": "c1"}\n'),
          ),
        ),
    },
    {
      // The first issue only.
      id: id('change-requests/core/decide/wire.ts', 'parseWireResponse'),
      run: () =>
        overIssues((issues) =>
          apiFn('change-requests/core/decide/wire.ts', 'parseWireResponse', {
            wireResponseSchema: issuesSchema(issues),
            schemaIssuePath,
          })([], {}),
        ),
    },
    {
      // The first issue only, under `what`.
      id: id('work-tracking/core/target-chat/TargetChatService.ts', 'parse'),
      run: () =>
        overIssues((issues) =>
          thrown(() =>
            apiFn('work-tracking/core/target-chat/TargetChatService.ts', 'parse', {
              TargetChatRefusedError,
              schemaIssuePath,
            })(issuesSchema(issues), {}, 'state'),
          ),
        ),
    },
    {
      // Messages only, no path.
      id: id('change-requests/features/cr-areas.routes.ts', 'reviseByPerson'),
      run: () =>
        overIssues((issues) =>
          thrown(() =>
            apiFn('change-requests/features/cr-areas.routes.ts', 'reviseByPerson', {
              editedEntry: (area: unknown) => area,
              newFunctionalAreaCollisions: () => [],
              reviseFunctionalAreaList: notReached,
              getFunctionalAreaListStore: notReached,
              actorId: notReached,
              getLogger: notReached,
              getChangeRequestService: notReached,
              getCrChangeNotifier: notReached,
              crFunctionalAreaListSchema: issuesSchema(issues),
              HttpError,
            })({ id: 'cr-1' }, [], [{ area: 'billing', role: 'primary' }], null, {
              kind: 'person',
              sub: 'auth0|person',
            }),
          ),
        ),
    },
    // ── `{ field, message }` ──
    {
      id: id('work-tracking/features/work-items/work-items.routes.ts', 'problemsOf'),
      run: () =>
        overIssues((issues) =>
          apiFn('work-tracking/features/work-items/work-items.routes.ts', 'problemsOf', {
            schemaIssueList,
          })(zodErrorOf(issues)),
        ),
    },
    {
      id: id('work-tracking/core/work-items/proposals.ts', 'problemsOfParse'),
      run: () =>
        overIssues((issues) =>
          apiFn('work-tracking/core/work-items/proposals.ts', 'problemsOfParse', {
            schemaIssueList,
          })(zodErrorOf(issues)),
        ),
    },
    {
      id: id('platform/features/mcp/stateless-server.ts', 'refusalOf'),
      run: () => overIssues((issues) => refusalOf(() => null)(zodErrorOf(issues))),
    },
    {
      id: id('run-insights/features/bot-tools/tools.ts', 'workItemCreate'),
      run: () =>
        overIssues((issues) => {
          const workItemCreate = apiFn(
            'run-insights/features/bot-tools/tools.ts',
            'workItemCreate',
            {
              // The call as it is (no other fields to keep): the fold is not what this pins.
              createKept: (args: unknown) => args,
              keptOtherFields: (_kind: unknown, args: unknown) => args,
              OtherFieldsTooLongError: class OtherFieldsTooLongError extends Error {},
              customerOfCaller: () => 'customer-1',
              getSubjectCustomers: () => ({ of: () => Promise.resolve(null) }),
              projectsOf: () => Promise.resolve([]),
              getOrgDirectory: () => ({
                customer: () => Promise.resolve({ id: 'customer-1', clientId: 'client-1' }),
              }),
              workItemInputSchema: issuesSchema(issues),
              HttpError,
              notFound: (what: string) => new HttpError(404, 'NOT_FOUND', what),
              getWorkItemCreator: () => ({
                create: () => Promise.reject(new Error('not reached')),
              }),
              SystemCreateRefusedError: class SystemCreateRefusedError extends Error {},
              recordedAs: (caller: unknown) => caller,
              schemaIssueList,
            },
          );
          return thrown(() =>
            workItemCreate(
              { kind: 'person', sub: 'auth0|person' },
              { kind: 'request', title: 'x' },
            ),
          );
        }),
    },
    {
      id: id('work-tracking/features/agent-interface/act-tools.ts', 'editedInput'),
      run: () =>
        overIssues((issues) => {
          const inputWithChanges = apiFn(
            'work-tracking/core/work-items/work-item-edits.ts',
            'inputWithChanges',
            {
              workItemInputSchema: issuesSchema(issues),
              WorkItemProblemsError,
              schemaIssueList,
            },
          );
          const editedInput = apiFn(
            'work-tracking/features/agent-interface/act-tools.ts',
            'editedInput',
            {
              writableFields: () => new Set(['title']),
              namedFields: () => ['title'],
              kindRules: () => ({ noun: 'A request' }),
              inputWithChanges,
              problemsError,
              validateWorkItem: () => [],
            },
          );
          return thrown(() => {
            try {
              return editedInput(
                {
                  id: 'wi-1',
                  kind: 'request',
                  status: 'todo',
                  cancelReason: null,
                  duplicateOfId: null,
                },
                { title: NON_ASCII },
              );
            } catch (error) {
              throw httpErrorOf(error);
            }
          });
        }),
    },
  ];

  const baseline = storedBaseline('issue-text');

  describe('byte identity — issue-text', () => {
    afterAll(() => {
      baseline.flush(rows);
    });

    it('names each row once, and every stored row has its row', () => {
      const { ids, stored } = baseline.idsOf(rows);
      expect(new Set(ids).size).toBe(ids.length);
      expect(stored).toEqual(ids);
    });

    it.each(rows)('$id', async (row) => {
      const { actual, stored } = await baseline.outputOf(row);
      expect(actual).toEqual(stored);
    });
  });
}

// ── stored-text ──────────────────────────────────────────────────────────────────────────────

// BASELINE — _plans/one-citation-reader-and-shared-helpers.md, Phase 0, step 0.3: the two cuts
// whose text is stored, on fixed inputs, kept in test/fixtures/byte-identity/stored-text.json:
//   - `cr-intake/to-intake-result.ts` `clip` (the `…` counts inside `max`), which writes the
//     intake decision fields `decision`, `chosen`, `reason`, `derivedFrom` and the honoured
//     contracts' `constraint` and `why` — pinned on its own and through `toIntakeResult`;
//   - `structured-contract/prose-cut.ts` `cutProse` / `cutJoined` (marker `' […]'`), which write
//     the committed `plan.yaml` summary. It stays out of `truncate`: a kept exception.
// Phase 5.1 moves the truncation copies onto `primitives/text`; these two keep their bytes. A row
// whose site moves switches its `run`, and its bytes must not change. A changed row is a bug
// unless the phase lists it. `ROGO_BASELINE_WRITE=1` rewrites the file.
{
  const SRC = 'apps/api/src';
  const id = (file: string, fn: string): string => `${SRC}/${file}:${fn}`;

  const SENTENCES =
    'The plan keeps every stored byte. It moves each copy onto one helper, e.g. the digest. ' +
    'A changed row is a bug unless the phase lists it! Is that clear? Yes.';
  const LIST_ENTRIES = [
    'Risk one is small.',
    'Risk two — Риски — is larger than the first one by far',
    'Risk three.',
    NON_ASCII,
  ];

  // Texts against the caps the call sites use, and the edges around them.
  const CUT_TEXTS = {
    ...TEXTS,
    sentences: SENTENCES,
    oneLongWord: 'x'.repeat(120),
    wordsNoStop: Array.from({ length: 40 }, (_, index) => `word${String(index)}`).join(' '),
    nonAsciiLong: `${NON_ASCII}. `.repeat(20),
    crlfSentences: 'First line.\r\nSecond line is here.\r\nThird.\r\n',
    quoteClosed: 'He said "stop." Then he left (quietly.) And the rest goes on and on and on.',
  };
  const CUT_MAXES = [0, 3, 4, 5, 10, 31, 40, 80, 500];

  const rows: Row[] = [
    {
      id: id('change-requests/core/cr-intake/to-intake-result.ts', 'clip'),
      run: () => {
        const clip = extractFunction<(text: string, max: number) => string>(
          fileURLToPath(
            new URL(
              '../../../src/change-requests/core/cr-intake/to-intake-result.ts',
              import.meta.url,
            ),
          ),
          'clip',
        );
        return Object.fromEntries(
          Object.entries(CUT_TEXTS).map(([label, text]) => [
            label,
            Object.fromEntries(
              [0, 1, 5, 13, 14, 200, 300, 400, 600].map((max) => [String(max), clip(text, max)]),
            ),
          ]),
        );
      },
    },
    {
      // The fields `clip` writes: each carried decision and each honoured contract.
      id: id('change-requests/core/cr-intake/to-intake-result.ts', 'toIntakeResult'),
      run: () => {
        const workItem = workItemOf('epic');
        const plan = {
          components: [
            { key: 'K1', name: 'Refund API', repositoryId: LEDGERLY, implementedBy: ['C1'] },
            { key: 'K2', name: NON_ASCII, repositoryId: LEDGERLY_ADMIN, implementedBy: ['C2'] },
          ],
          contracts: [
            {
              key: 'T1',
              between: ['K1', 'K2'],
              what: `${'The admin reads every refund the API makes, '.repeat(14)}end.`,
              honouredBy: ['C1', 'C2'],
            },
            { key: 'T2', between: ['K2', 'K1'], what: NON_ASCII, honouredBy: ['C1'] },
          ],
          designDecisions: [
            {
              key: 'ED1',
              decision: 'd'.repeat(200),
              chosen: `${NON_ASCII} `.repeat(16),
              alternatives: [{ option: 'Queue', whyNot: 'Too slow.' }],
              concerns: ['C1'],
            },
            {
              key: 'ED2',
              decision: 'd'.repeat(199),
              chosen: 'c'.repeat(201),
              alternatives: Array.from({ length: 6 }, (_, index) => ({
                option: `Option ${String(index)}`,
                whyNot: `It fails case ${String(index)} for a reason that takes some words.`,
              })),
              concerns: ['C1', 'C2'],
            },
            {
              key: 'ED3',
              decision: TEXTS.crlf,
              chosen: '',
              alternatives: [{ option: NON_ASCII, whyNot: '' }],
              concerns: ['C2'],
            },
          ],
        } as unknown as EpicPlan;
        const proposal = { ...nullProposal('epic_two_crs', workItem), epicPlan: plan };
        const out: Record<string, string> = {};
        for (const key of ['C1', 'C2']) {
          const result = toIntakeResult({
            proposal,
            key,
            workItem,
            intake: { number: 1, workItemRef: 'E-9' },
          });
          out[`${key}.decisions`] = show(
            result.decisions.filter(
              (decision) => decision.source === 'carried' && decision.id.startsWith('ED'),
            ),
          );
          out[`${key}.constraints`] = show(
            result.constraints.filter((constraint) => constraint.constraint.startsWith('Honours ')),
          );
        }
        return out;
      },
    },
    {
      id: id('change-requests/core/structured-contract/prose-cut.ts', 'cutProse'),
      run: () => {
        return Object.fromEntries([
          ...Object.entries(CUT_TEXTS).map(([label, text]) => [
            label,
            Object.fromEntries(CUT_MAXES.map((max) => [String(max), cutProse(text, max)])),
          ]),
          [
            'entryEnds',
            Object.fromEntries(
              CUT_MAXES.map((max) => [String(max), cutProse(SENTENCES, max, [12, 30, 61])]),
            ),
          ],
        ]) as Record<string, Record<string, string>>;
      },
    },
    {
      id: id('change-requests/core/structured-contract/prose-cut.ts', 'cutJoined'),
      run: async () => ({
        space: await over(Object.fromEntries(CUT_MAXES.map((max) => [String(max), max])), (max) =>
          cutJoined(LIST_ENTRIES, max),
        ),
        semicolon: await over(
          Object.fromEntries(CUT_MAXES.map((max) => [String(max), max])),
          (max) => cutJoined(LIST_ENTRIES, max, '; '),
        ),
        none: cutJoined([], 10),
        oneEntry: cutJoined([SENTENCES], 40, '\n'),
      }),
    },
  ];

  const baseline = storedBaseline('stored-text');

  describe('byte identity — stored-text', () => {
    afterAll(() => {
      baseline.flush(rows);
    });

    it('names each row once, and every stored row has its row', () => {
      const { ids, stored } = baseline.idsOf(rows);
      expect(new Set(ids).size).toBe(ids.length);
      expect(stored).toEqual(ids);
    });

    it.each(rows)('$id', async (row) => {
      const { actual, stored } = await baseline.outputOf(row);
      expect(actual).toEqual(stored);
    });
  });
}
