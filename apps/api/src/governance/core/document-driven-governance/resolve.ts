// One resolution of a CR's document delivery, used by every caller
// (doc-catalog Phase 3) — the `resolveCrReadScope` discipline: headless
// (`ContextGatherer`) and interactive (`AgentSessionService`) runs of the
// same activity must be handed the SAME documents, so the resolution lives
// here once. The caller supplies only how to see the repository.
//
//   mode 'resolve'  compile the catalog fresh (design triage — the writer)
//   mode 'pinned'   read the committed `documents-profile.json`; a missing
//                   or unreadable file (pre-existing CRs, skipped design)
//                   resolves fresh WITH A LOGGED WARNING — never a failure,
//                   never a silent empty delivery.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  activityTypeDefinition,
  liveActivityTypes,
} from '../../../change-requests/core/activities/activity-types.js';
import type { CrAreas } from '../../../change-requests/core/domain/cr-areas.js';
import { getPhaseService } from '../../../change-requests/core/ports/PhaseService.port.js';
import { getPlanFileStore } from '../../../change-requests/core/ports/PlanFileStore.port.js';
import { exportProvenanceOf } from '../../../change-requests/core/review-protocol/export-provenance.js';
import { withAuditPanel } from '../../../platform/core/audit/panel.js';
import { getAuditEmitter } from '../../../platform/core/ports/AuditEmitter.port.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import {
  compileAreaIndexFromFiles,
  listRepoFiles,
} from '../code-map-driven-governance/area-map.js';
import type { RepoSource } from '../code-map-driven-governance/cr-read-scope.js';
import { meetingIds } from '../code-map-driven-governance/hierarchy.js';
import { withFactDocuments } from '../known-facts/delivery.js';
import { isFactDocumentPath } from '../known-facts/fact.js';
import { knownFacts } from '../known-facts/index.js';
import type { ProducerLedger } from '../obligation-ledger/attestation-rule.js';
import { judgeCallsOn, ledgerDeliveredTo } from '../obligation-ledger/attestation-rule.js';
import { getDocumentCatalog } from '../ports/DocumentCatalog.port.js';
import { findDocumentRounds } from '../ports/DocumentRounds.port.js';
import { getGovernanceLog } from '../ports/GovernanceLog.port.js';
import { nullOnReadFailure } from '../read-failure.js';
import { activityDocumentFacts } from './activity-facts.js';
import type { DocumentProfile, ProducerClaim } from './profile.js';
import { buildDocumentProfile, parseDocumentsProfile, profileForActivity } from './profile.js';
import type { DocumentPathSource, ScopedPaths } from './scope.js';
import { planScopedPaths, workingTreeScopedPaths } from './scope.js';
import type { DocumentCrFacts } from './select.js';
import { effectiveSeverity } from './select.js';

// The disk-backed RepoSource, for callers that live beside the worktree
// (design triage's gate context; the headless gatherer builds its own so it
// can share `readOptional`). Same fs-in-core precedent as `compileAreaIndex`.
export function diskRepoSource(worktreePath: string): Promise<RepoSource> {
  return listRepoFiles(worktreePath).then((allPaths) => ({
    allPaths,
    // Unreadable is still null; the read failure is logged (16.2).
    read: (relPath: string) =>
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- paths derive from the worktree root
      readFile(path.join(worktreePath, relPath), 'utf8').catch(
        nullOnReadFailure('documents.repo_file.unreadable', { path: relPath }),
      ),
  }));
}

export interface DocumentResolveParams {
  // How to see the repository — disk for production, a Map for the fakes.
  source: RepoSource;
  // Key for the catalog port (and the fake's Map).
  worktreePath: string;
  activityType: string;
  mode: 'resolve' | 'pinned';
  // The analyst's classification; null = unclassified (superset semantics).
  areas: CrAreas | null;
  // Repo-root-relative path of the committed profile
  // (`crDocumentsProfileRel(...)`). Required for mode 'pinned'; mode
  // 'resolve' never reads it.
  profileRelPath?: string;
  // audit-pipeline Phase 2 — the record this delivery is for. When set, the
  // resolved delivery is emitted as `documents.delivered` against it, HERE,
  // so the headless gatherer, the interactive session and the fake all
  // record it the same way, before any prompt is built. Omit for a
  // resolution that delivers to no activity (the triage's CR-wide superset).
  audit?: DocumentDeliveryAudit;
  // The upstream producers' blocking claims this activity reads under its
  // prior outputs (`blockingClaimsOf`) — a reviewer's. They rank a claimed
  // document ahead of an unclaimed one at the cap, and the ones that still
  // miss it are named on the profile (review-gate-robustness 4a/4b). Every
  // host passes the same claims, or a headless and a session reviewer would
  // be shown different sets.
  producerClaims?: readonly ProducerClaim[];
  // Whether this activity attests those claims (its contract's
  // `attestsObligations`) — then the profile names the claims and the lists it owes.
  attestsUpstream?: boolean;
  // The producers' lists this activity attests (`producerLedgersOf`), as they stamped them
  // (design-review-convergence 7.2) — carried on the profile as `ledgersOwed` when it attests,
  // each narrowed HERE to the documents this activity is delivered (in-session-doer-validation
  // 9.2), so every host shows the same part of each list and the gate owes exactly that part.
  // Each carries the independent judge's calls on its answers (in-session-doer-validation 6.3),
  // narrowed with it.
  producerLedgers?: readonly ProducerLedger[];
  // Whether the work this activity attests is code that exists (its contract's
  // `attestsObligations.codeExists`, a code review): then each list is also narrowed past the
  // obligations its producer answered in its own work (`ledgerDeliveredTo`, as its gate does).
  attestsCode?: boolean;
  // Whether this activity answers its obligation list (its contract's `answersObligations`) —
  // carried on the profile as `rowsOwed`, so only those activities are told they owe rows
  // (pipeline-efficiency #12c). Omitted: owed, as before.
  filesConformance?: boolean;
  // Where this run sits, for an activity that declares `documentPaths`
  // (pipeline-efficiency #12a): the facts the files are read from. Every
  // host passes the same ones and the reads happen HERE, so a headless and
  // an interactive run at the same point are shown the same set. Omitted:
  // the superset.
  position?: DocumentRunPosition;
}

export interface DocumentRunPosition {
  repositoryId: string;
  changeRequestId: string;
  // The CR branch — the working tree is read against its head.
  branch: string;
  // Repo-root-relative CR docs dir (`crDocsDirRel`); the plan file lives in it.
  crDocsDirRel: string;
  // The phase row this run belongs to; null at CR level.
  phaseId: string | null;
}

export interface DocumentDeliveryAudit {
  changeRequestId: string;
  activityRecordId: string;
  phaseId?: string | null;
  correlationId?: string;
  // The run's place on a panel (_plans/review-panels.md 5.3): anything with a
  // `role` and a member's `key`. Absent: a single agent's run.
  panel?: unknown;
}

// How the superset was obtained: the committed profile, or a fresh compile —
// and, for a pinned caller that had to fall back, why. The fact that used to
// die in a `warn`.
export interface DocumentResolution {
  profile: DocumentProfile;
  mode: 'pinned' | 'fresh';
  fallbackReason?: string;
}

/**
 * The per-activity document delivery: the CR-wide superset (read or
 * resolved per `mode`) filtered to this activity. `null` when the activity
 * type is unknown to the registry — logged, never thrown: a catalog problem
 * must not take an activity down.
 */
export async function resolveDocumentsForActivity(
  params: DocumentResolveParams,
): Promise<DocumentProfile | null> {
  const rounds = findDocumentRounds();
  const profile =
    params.audit === undefined || rounds === undefined
      ? await resolveFreshDocuments(params)
      : await rounds.resolve(params.audit, () => resolveFreshDocuments(params));
  if (profile !== null && params.audit !== undefined)
    recordDelivery(params.activityType, params.audit, profile);
  return profile;
}

async function resolveFreshDocuments(
  params: DocumentResolveParams,
): Promise<DocumentProfile | null> {
  const definition = activityTypeDefinition(params.activityType);
  if (definition === null) {
    getGovernanceLog().warn({ activityType: params.activityType }, 'documents.activity.unknown');
    return null;
  }

  const crFacts = await crFactsFor(params);
  const resolution = await resolveSuperset(params, crFacts);
  // The accepted known facts are documents too (verified-review-cycle 10.2), from the store until
  // their file lands, each re-checked on its source first.
  const superset = await withKnownFacts(params, resolution.profile, crFacts);
  // The superset is resolved without paths; this activity's slice is
  // matched against the files its run is at, once they are known.
  const changedPaths = await changedPathsFor(definition.documentPaths, params);
  const slice = profileForActivity(
    superset,
    activityDocumentFacts(definition),
    { ...crFacts, changedPaths },
    params.producerClaims ?? [],
    params.attestsUpstream === true,
  );
  const profile: DocumentProfile = {
    ...slice,
    ...(params.attestsUpstream === true && {
      ledgersOwed: ledgersOwedBy(slice, params.producerLedgers ?? [], params.attestsCode === true),
    }),
    rowsOwed: params.filesConformance !== false,
    resolution: {
      mode: resolution.mode,
      ...(resolution.fallbackReason !== undefined && {
        fallbackReason: resolution.fallbackReason,
      }),
    },
  };
  logResolved(params, profile, changedPaths);
  return profile;
}

// The superset with the repository's accepted known facts in it (verified-review-cycle 10.2,
// `known-facts/delivery.ts`): one `reference` document per functional area, from the store — the
// file's copy, landed or not, replaced by it — selected by the same axes as every document. Each
// fact is checked on its own source in this worktree first (`KnownFactsService.forRun`): one its
// source no longer says is flagged for retirement on this change request and not delivered (10.3).
// The committed superset's digest stays the one it was committed with. No store wired, no run
// position, or the store unread (logged): the superset as it was.
async function withKnownFacts(
  params: DocumentResolveParams,
  profile: DocumentProfile,
  crFacts: DocumentCrFacts,
): Promise<DocumentProfile> {
  const service = knownFacts();
  const position = params.position;
  if (service === null || position === undefined) return profile;
  try {
    const facts = await service.forRun({
      changeRequestId: position.changeRequestId,
      repositoryId: position.repositoryId,
      read: params.source.read,
    });
    const landed = profile.entries.filter((entry) => isFactDocumentPath(entry.sourceFile));
    if (facts.delivered.length === 0 && landed.length === 0) return profile;
    const index = await withFactDocuments(
      { documents: landed.map(({ matchedBy: _matchedBy, ...doc }) => doc), warnings: [] },
      facts.delivered,
      facts.owned,
    );
    const built = buildDocumentProfile(index, liveActivityTypes(), crFacts);
    return {
      ...profile,
      entries: [
        ...profile.entries.filter((entry) => !isFactDocumentPath(entry.sourceFile)),
        ...built.entries,
      ],
    };
  } catch (error) {
    getGovernanceLog().warn({ err: error }, 'documents.known_facts_unread');
    return profile;
  }
}

// Why a delivered document reached this activity, coarsely: a producer claimed it, or it is
// bound to paths, to functional areas, or to neither (it reaches every run of its activities).
type SelectionReason = 'claimed' | 'path' | 'area' | 'unscoped';

function selectionReason(
  entry: DocumentProfile['entries'][number],
  claimed: ReadonlySet<string>,
): SelectionReason {
  if (claimed.has(entry.id)) return 'claimed';
  if (entry.paths.length > 0) return 'path';
  if (entry.functionalAreas.length > 0) return 'area';
  return 'unscoped';
}

// `documents.delivered` is the audit fact; this is the run's narrative line (run-logging
// 16.1): which documents the step got, why each, and how the superset was obtained.
function logResolved(
  params: DocumentResolveParams,
  profile: DocumentProfile,
  changedPaths: string[] | null,
): void {
  const claimed = new Set((params.producerClaims ?? []).map((claim) => claim.documentId));
  const documents = profile.entries.map((entry) => ({
    id: entry.id,
    reason: selectionReason(entry, claimed),
  }));
  const counts = new Map<SelectionReason, number>();
  for (const { reason } of documents) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const byReason = Object.fromEntries(counts);
  getGovernanceLog().info(
    {
      activityType: params.activityType,
      mode: profile.resolution?.mode,
      ...(profile.resolution?.fallbackReason !== undefined && {
        fallbackReason: profile.resolution.fallbackReason,
      }),
      documents,
      byReason,
      ...(profile.ledgersOwed !== undefined && { ledgersOwed: profile.ledgersOwed.length }),
      changedPaths: changedPaths === null ? null : changedPaths.length,
      compileWarnings: profile.warnings.length,
    },
    'documents.resolved',
  );
}

// Each producer's list as this activity owes it: the obligations on the documents its slice
// delivers (`ledgerDeliveredTo`, the rule its gate narrows by), and the documents of the list left
// out. A phase's code review is shown of the design's list only what the phase's diff reaches —
// and of the judge's calls, only those on that part. A reviewer of code (`attestsCode`) is also
// shown none of the obligations the producer answered in its own work; those on its documents are
// named.
function ledgersOwedBy(
  slice: DocumentProfile,
  producerLedgers: readonly ProducerLedger[],
  attestsCode: boolean,
): NonNullable<DocumentProfile['ledgersOwed']> {
  const delivered = new Set(slice.entries.map((entry) => entry.id));
  return producerLedgers.map((owed) => {
    const notDelivered = [
      ...new Set(
        owed.ledger.obligations
          .map((obligation) => obligation.documentId)
          .filter((documentId) => !delivered.has(documentId)),
      ),
    ];
    const answeredInWork = attestsCode
      ? owed.ledger.obligations
          .filter(
            (obligation) =>
              obligation.answeredInWork === true && delivered.has(obligation.documentId),
          )
          .map((obligation) => obligation.id)
      : [];
    const ledger = ledgerDeliveredTo(owed.ledger, delivered, attestsCode);
    const judgeCalls = judgeCallsOn(owed.judgeCalls ?? [], ledger);
    return {
      activityType: owed.activityType,
      ledger,
      ...(notDelivered.length > 0 && { notDelivered }),
      ...(answeredInWork.length > 0 && { answeredInWork }),
      ...(judgeCalls.length > 0 && { judgeCalls }),
      ...(owed.outOfBounds !== undefined &&
        owed.outOfBounds.length > 0 && { outOfBounds: owed.outOfBounds }),
      // Every claim, whatever documents were delivered: a claim is about the code, not a document.
      ...(owed.claims !== undefined && owed.claims.length > 0 && { claims: owed.claims }),
    };
  });
}

// What an activity was delivered, as `documents.delivered` carries it and as
// the attempt's `activity_records.documents_delivered` keeps it
// (_plans/cr-retro/run-analysis-service.md, 2.1) — the claims it was not
// delivered included, which the fact leaves out.
export interface DocumentsDelivered {
  profileDigest: string;
  mode: 'pinned' | 'fresh';
  fallbackReason?: string;
  delivered: {
    id: string;
    digest: string;
    severity: ReturnType<typeof effectiveSeverity>;
    evidence: DocumentProfile['entries'][number]['evidence'];
    delivery: DocumentProfile['entries'][number]['delivery'];
  }[];
  claimsNotDelivered?: NonNullable<DocumentProfile['claimsNotDelivered']>;
  // Each delivered document's scope, by id (design-review-convergence 7.10): what the run
  // audit's coverage gauge matches the CR's changed areas and paths against. Kept on the
  // attempt's record only, never on the `documents.delivered` fact; absent on a record from
  // before, which the gauge reads as "unknown", never as "uncovered".
  scopes?: DeliveredScope[];
}

export interface DeliveredScope {
  id: string;
  functionalAreas: string[];
  paths: string[];
  excludePaths: string[];
}

export function documentsDeliveredOf(profile: DocumentProfile): DocumentsDelivered {
  return {
    ...deliveryFactOf(profile),
    ...(profile.claimsNotDelivered !== undefined && {
      claimsNotDelivered: profile.claimsNotDelivered,
    }),
    scopes: profile.entries.map((entry) => ({
      id: entry.id,
      functionalAreas: [...entry.functionalAreas],
      paths: [...entry.paths],
      excludePaths: [...entry.excludePaths],
    })),
  };
}

// The `documents.delivered` payload: everything above but the claims.
function deliveryFactOf(profile: DocumentProfile): Omit<DocumentsDelivered, 'claimsNotDelivered'> {
  return {
    profileDigest: profile.profileDigest,
    // A profile resolved before `resolution` existed was a fresh compile.
    mode: profile.resolution?.mode ?? 'fresh',
    ...(profile.resolution?.fallbackReason !== undefined && {
      fallbackReason: profile.resolution.fallbackReason,
    }),
    delivered: profile.entries.map((entry) => ({
      id: entry.id,
      digest: entry.digest,
      severity: effectiveSeverity(entry),
      evidence: entry.evidence,
      delivery: entry.delivery,
    })),
  };
}

// `documents.delivered` — what this activity was SUPPOSED to handle,
// materialised before execution. Emitted once per resolution; a resumed
// session resolves again and the ledger upserts.
function recordDelivery(
  activityType: string,
  audit: DocumentDeliveryAudit,
  profile: DocumentProfile,
): void {
  getAuditEmitter().emit({
    type: 'documents.delivered',
    ...(audit.correlationId !== undefined && { correlationId: audit.correlationId }),
    subject: withAuditPanel(
      {
        changeRequestId: audit.changeRequestId,
        activityRecordId: audit.activityRecordId,
        activityType,
        ...(audit.phaseId != null && { phaseId: audit.phaseId }),
      },
      audit.panel,
    ),
    payload: deliveryFactOf(profile),
  });
}

/**
 * The CR-wide superset by itself — what `design_triage` commits as
 * `documents-profile.json` and what the gates compare conformance rows
 * against.
 */
export async function resolveCrDocumentProfile(
  params: Omit<DocumentResolveParams, 'activityType' | 'audit'>,
): Promise<DocumentProfile> {
  const resolution = await resolveSuperset(params, await crFactsFor(params));
  return resolution.profile;
}

async function resolveSuperset(
  params: Omit<DocumentResolveParams, 'activityType' | 'audit'>,
  crFacts: DocumentCrFacts,
): Promise<DocumentResolution> {
  let fallbackReason: string | undefined;
  if (params.mode === 'pinned') {
    const pinned = await readPinnedProfile(params);
    if (pinned.profile !== null) return { profile: pinned.profile, mode: 'pinned' };
    fallbackReason = pinned.fallbackReason;
    getGovernanceLog().warn({ fallbackReason }, 'documents.pinned.fallback');
  }
  const index = await getDocumentCatalog().compile(params.worktreePath);
  logCompileWarnings(index.warnings);
  return {
    profile: buildDocumentProfile(index, liveActivityTypes(), crFacts),
    mode: 'fresh',
    ...(fallbackReason !== undefined && { fallbackReason }),
  };
}

// A fresh compile's warnings — a `_rogo` document with bad YAML, an invalid schema, a
// duplicate id — each leaves a document out of delivery; one named line each, naming the
// file (16.1). A pinned profile's warnings were the design's compile, logged then.
function logCompileWarnings(warnings: readonly string[]): void {
  const log = getGovernanceLog();
  for (const warning of warnings) {
    const at = warning.indexOf(': ');
    const named = at > 0 && !warning.slice(0, at).includes(' ');
    log.warn(
      named
        ? { sourceFile: warning.slice(0, at), problem: warning.slice(at + 2) }
        : { problem: warning },
      'documents.compile.warning',
    );
  }
}

async function readPinnedProfile(
  params: Omit<DocumentResolveParams, 'activityType' | 'audit'>,
): Promise<
  { profile: DocumentProfile; fallbackReason?: never } | { profile: null; fallbackReason: string }
> {
  if (params.profileRelPath === undefined) {
    // A pinned caller that forgot the path is a programming error, not a
    // recoverable state — fail loud rather than quietly resolving fresh.
    throw new Error("documents: mode 'pinned' requires profileRelPath");
  }
  const raw = await params.source.read(params.profileRelPath);
  if (raw === null) {
    return {
      profile: null,
      fallbackReason: `${params.profileRelPath} not on disk (pre-existing CR or skipped design)`,
    };
  }
  try {
    return { profile: parseDocumentsProfile(raw) };
  } catch (error) {
    return {
      profile: null,
      fallbackReason: `${params.profileRelPath} unreadable (${errorMessage(error)})`,
    };
  }
}

// CR facts the superset is resolved on: the SUPERSET on the axes the
// gatherer cannot answer (files → changedPaths null, supplied per activity
// by `changedPathsFor`; kind and rigor not threaded → null). Exported for
// `pnpm obligations:list`, which must expand areas the way delivery does.
export async function crFactsFor(
  params: Pick<DocumentResolveParams, 'source' | 'areas'>,
): Promise<DocumentCrFacts> {
  let areas: string[] | null = null;
  if (params.areas !== null) {
    const index = await compileAreaIndexFromFiles(params.source.allPaths, params.source.read);
    // Every id a document may be bound to and still reach this CR: every
    // functional area that MEETS one the CR names (functional-area-hierarchy
    // 2.2). A document on `api` reaches a CR classified `api-persistence` (up
    // the parent chain), and a document on `api-persistence` reaches a CR
    // classified `api` (a parent covers its descendants); siblings do not
    // meet. The CR's former ids resolve first, and the former ids of every
    // area reached are added, so a document still bound to an old id
    // resolves (2.4). An id the map does not know reaches only itself. The
    // one shared, cycle-safe traversal (`hierarchy.ts`), no walk of its own.
    areas = meetingIds(index, [params.areas.primary, ...params.areas.touched], {
      withFormer: true,
    });
  }
  return { areas, changedPaths: null, requestKind: null, rigor: null };
}

// The files this activity's documents are matched against (#12a), or null
// for the superset: an activity that declares no `documentPaths`, a caller
// that passed no position, a CR-level run of a `working_tree` activity, or a
// read that failed — the last logged, since it delivers more than it should.
async function changedPathsFor(
  source: DocumentPathSource | undefined,
  params: Pick<DocumentResolveParams, 'worktreePath' | 'position'>,
): Promise<string[] | null> {
  if (source === undefined || params.position === undefined) return null;
  const scoped =
    source === 'plan'
      ? await planPathsAt(params.worktreePath, params.position)
      : await workingTreePathsAt(params.position);
  if (scoped.paths === null && scoped.reason !== undefined) {
    // Delivers every path-scoped document: more than it should.
    getGovernanceLog().warn({ reason: scoped.reason }, 'documents.path_scope.fallback');
  }
  return scoped.paths;
}

// The plan, through `IPlanFileStore` — the one reader of that file, the same
// read the gatherer's `source_files_in_phase` makes — the phase's files at a
// phase step (its row's position in the plan), every phase's at CR level.
async function planPathsAt(
  worktreePath: string,
  position: DocumentRunPosition,
): Promise<ScopedPaths> {
  let phaseNumber: number | null = null;
  if (position.phaseId !== null) {
    const row = await getPhaseService().findById(position.phaseId);
    if (row === null) return { paths: null, reason: `phase ${position.phaseId} not found` };
    phaseNumber = row.phaseNumber;
  }
  try {
    const plan = await getPlanFileStore().read(
      worktreePath,
      path.join(worktreePath, position.crDocsDirRel),
      position.changeRequestId,
    );
    return planScopedPaths(plan, phaseNumber);
  } catch (error) {
    return {
      paths: null,
      reason: `plan file unreadable (${errorMessage(error)})`,
    };
  }
}

// The phase's uncommitted files — the branch head against the worktree, the
// rule the gate's "Now" block reads (`gate-history-builder.ts`). A CR-level
// run has no phase working tree: the superset, and nothing to warn about.
async function workingTreePathsAt(position: DocumentRunPosition): Promise<ScopedPaths> {
  if (position.phaseId === null) return { paths: null };
  try {
    const git = getGitService();
    const head = await git.headSha(position.repositoryId, position.branch);
    if (head === null) return { paths: null, reason: `branch ${position.branch} has no head` };
    const rows = await git.changedFiles(
      position.repositoryId,
      position.changeRequestId,
      head,
      null,
    );
    return {
      paths: workingTreeScopedPaths(
        rows,
        position.crDocsDirRel,
        await exportProvenanceOf(position),
      ),
    };
  } catch (error) {
    return {
      paths: null,
      reason: `working tree unreadable (${errorMessage(error)})`,
    };
  }
}
