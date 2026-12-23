'use client';

// The commit step's scope verdict, for a human (code-map plan, Phase 8.2).
//
// What the code map knows about where this change actually landed. It is
// EVIDENCE, not a failure state: a change outside its named functional areas
// is frequently correct, and a machine cannot tell which — the reviewer
// decides. The 94-row pipeline-record dump is gone: the code files are
// `FileRow`s, one outside carries every functional area it belongs to in
// warning tone — by name, from the repository's code map, with its path on
// hover (_plans/functional-areas/functional-area-hierarchy.md, 4.5) — and the
// pipeline records fold to one count.

import {
  type ContainedFile,
  type FunctionalAreaCheck,
  functionalAreaCheckSchema,
  type RepositoryFunctionalAreas,
  type ScopeVerdictWire,
  scopeVerdictSchema,
} from '@rogo/api-schemas';
import { isPipelineRecord } from '@/change-requests/lib/fileChanges';
import { shortSha } from '@/change-requests/lib/stepState';
import { resolveArea } from '@/governance/components/functional-areas/areaTree';
import { useFunctionalAreas } from '@/governance/components/functional-areas/useFunctionalAreas';
import { type DiffCount, diffCount } from '@/shared/lib/status';

import { FileRow } from './kit/FileRow';
import { type NumberItem, Numbers } from './kit/Numbers';
import { useFileDialog } from './kit/useFileDialog';
import { Verdict } from './kit/Verdict';
import type { PanelFileProps } from './panelFileProps';
import { asRecord, Fold, Section } from './stepPanelKit';

/** The commit's functional area check (15-functional-domain-gates); null when none was recorded. */
export function functionalAreaCheckOf(
  record: PanelFileProps['record'],
): FunctionalAreaCheck | null {
  const parsed = functionalAreaCheckSchema.safeParse(record?.outputData?.['functionalAreaCheck']);
  return parsed.success ? parsed.data : null;
}

// What the commit found of the change request's functional area list: the phase's findings failed
// the commit, the before-PR ones are refused at the submit that completes the change. Nothing for a commit
// that recorded no check (a change request from before the list).
function FunctionalAreaFindings({ check }: { readonly check: FunctionalAreaCheck | null }) {
  if (check === null) return null;
  const rows = [
    ...check.phase.map((finding) => ({ finding, when: 'failed the commit' })),
    ...check.beforePr.map((finding) => ({
      finding,
      when: 'refused when the change is handed in complete',
    })),
  ];
  return (
    <div data-testid="functional-area-findings">
      <Section
        title="Functional areas"
        hint="The change request's functional area list, against the map this change wrote."
      >
        {rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No finding: the code stays on the list and the map is in step.
          </p>
        ) : (
          <ul className="space-y-1">
            {rows.map(({ finding, when }) => (
              <li key={`${when}-${finding.rule}`} className="text-xs">
                <span className="font-mono text-warning">{finding.rule}</span>{' '}
                <span className="text-muted-foreground">({when})</span> — {finding.message}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

function verdictOf(record: PanelFileProps['record']): ScopeVerdictWire | null {
  const parsed = scopeVerdictSchema.safeParse(record?.outputData?.['scopeVerdict']);
  return parsed.success ? parsed.data : null;
}

// What the scope check names a file no functional area claims
// (`core/governance/code-map-driven-governance/containment.ts`).
const UNCLAIMED = 'unclaimed';

// Every functional area a file belongs to: `areas` when the verdict carries it, else the one
// `area` an older verdict recorded; none for an unclaimed file.
function areasOfFile(file: ContainedFile): string[] {
  if (file.areas !== undefined) return file.areas;
  return file.area === UNCLAIMED ? [] : [file.area];
}

// Whether a file outside the named functional areas is listed, so the code map is worth reading.
function anyOutside(verdict: ScopeVerdictWire | null): boolean {
  return (
    verdict?.kind === 'checked' &&
    verdict.files.some((f) => f.status === 'out-of-scope' && !isPipelineRecord(f.path))
  );
}

// The code map of the CR's repository, when a file outside the named functional areas needs
// it named and there is an api to read it from; nothing is read otherwise.
function useOutsideCatalog(
  verdict: ScopeVerdictWire | null,
  { snapshot, apiUrl, accessToken }: Pick<PanelFileProps, 'snapshot' | 'apiUrl' | 'accessToken'>,
): { repositoryId: string | undefined; repositories: readonly RepositoryFunctionalAreas[] } {
  const repositoryId = snapshot?.changeRequest.repositoryId;
  const wanted = repositoryId !== undefined && apiUrl !== undefined && anyOutside(verdict);
  const { repositories } = useFunctionalAreas(
    { apiUrl: apiUrl ?? '', accessToken: accessToken ?? '' },
    wanted ? [repositoryId] : [],
  );
  return { repositoryId, repositories };
}

// An outside file's functional areas, each by name with its path on hover; the ids while the
// code map is not there.
function OutsideAreas({
  file,
  repositoryId,
  repositories,
}: {
  readonly file: ContainedFile;
  readonly repositoryId: string | undefined;
  readonly repositories: readonly RepositoryFunctionalAreas[];
}) {
  const ids = areasOfFile(file);
  return (
    <span className="shrink-0 pr-2 text-xs text-warning" data-slot="scope-file-areas">
      {ids.length === 0
        ? 'no functional area'
        : ids.map((id, index) => {
            const resolved =
              repositoryId === undefined
                ? { label: id, title: id }
                : resolveArea(repositories, { repositoryId, functionalAreaId: id });
            return (
              <span key={id} title={resolved.title}>
                {index > 0 ? ', ' : ''}
                {resolved.label}
              </span>
            );
          })}
    </span>
  );
}

interface CoherenceBreachWire {
  readonly code: string;
  readonly detail: string;
}

function coherenceBreachesOf(record: PanelFileProps['record']): CoherenceBreachWire[] {
  const value = record?.outputData?.['coherenceBreaches'];
  if (!Array.isArray(value)) return [];
  const breaches: CoherenceBreachWire[] = [];
  for (const item of value) {
    const row = asRecord(item);
    if (row === null) continue;
    const code = row['code'];
    const detail = row['detail'];
    if (typeof code === 'string' && typeof detail === 'string') breaches.push({ code, detail });
  }
  return breaches;
}

const BREACH_LABEL = new Map<string, string>([
  ['planned_file_untouched', 'Planned file never touched'],
  ['missing_artifact', 'Missing artifact'],
  ['cited_file_not_in_diff', 'Cited file not in the diff'],
  ['plan_not_satisfied', 'Plan not satisfied'],
]);

function breachLabel(code: string): string {
  return BREACH_LABEL.get(code) ?? code;
}

// The one `Numbers` cell for the diff. Split out of `ScopePanel` so the
// three-way branch (real counts / "not captured" / nothing to show at all)
// reads as three returns rather than a nested ternary.
function diffLinesItems(
  hasDiffData: boolean,
  hasCodeFiles: boolean,
  counts: DiffCount,
): NumberItem[] {
  if (hasDiffData) {
    return [
      {
        value: (
          <>
            <span className="text-success">{counts.additions}</span>{' '}
            <span className="text-destructive">{counts.deletions}</span>
          </>
        ),
        label: 'lines',
      },
    ];
  }
  if (hasCodeFiles) {
    return [{ value: 'diff', label: 'not captured', tone: 'text-muted-foreground' }];
  }
  return [];
}

function CoherenceBreachesFold({
  breaches,
}: {
  readonly breaches: readonly CoherenceBreachWire[];
}) {
  if (breaches.length === 0) return null;
  return (
    <Fold
      title={`Coherence breaches (${String(breaches.length)})`}
      hint="What the cross-phase oracle flagged: plan vs. what actually landed."
    >
      <ul className="space-y-1" data-testid="scope-coherence-breaches">
        {breaches.map((breach) => (
          <li key={`${breach.code}:${breach.detail}`} className="text-xs">
            <span className="font-medium text-warning">{breachLabel(breach.code)}</span>
            <span className="text-muted-foreground"> — {breach.detail}</span>
          </li>
        ))}
      </ul>
    </Fold>
  );
}

export function ScopePanel({
  record,
  changes,
  loadDiff,
  snapshot,
  apiUrl,
  accessToken,
}: PanelFileProps) {
  const verdict = verdictOf(record);
  const { open, dialog } = useFileDialog(changes, loadDiff);
  // The repository's code map names the functional areas of the files outside.
  const catalog = useOutsideCatalog(verdict, { snapshot, apiUrl, accessToken });
  // A commit from before this check existed, or one whose diff could not be
  // read. Showing nothing is right — an empty "Scope" heading would read as
  // "nothing was out of scope", which is a claim we cannot make.
  if (verdict === null) return null;

  const breaches = coherenceBreachesOf(record);
  const output = record?.outputData;
  const committed = output?.['committed'] === true;
  const sha = typeof output?.['sha'] === 'string' ? output['sha'] : null;
  const branch = typeof output?.['branch'] === 'string' ? output['branch'] : null;

  if (verdict.kind !== 'checked') {
    return (
      <div className="space-y-4 text-sm" data-testid="scope-panel">
        <Verdict
          tone={committed ? 'success' : 'muted'}
          verdict={committed ? 'Committed' : 'Nothing to commit'}
        />
        {(sha !== null || branch !== null) && (
          <p className="font-mono text-xs text-muted-foreground">
            {sha !== null && shortSha(sha)}
            {sha !== null && branch !== null && '  '}
            {branch}
          </p>
        )}
        <Section title="Scope" hint="What the code map knows about where this change landed.">
          <p className="text-xs text-muted-foreground" data-testid="scope-not-checked">
            {verdict.kind === 'unclassified'
              ? 'No scope check: this change request has no functional area classification, so there was nothing to compare against.'
              : `No scope check: ${verdict.reason}.`}
          </p>
          <CoherenceBreachesFold breaches={breaches} />
        </Section>
        <FunctionalAreaFindings check={functionalAreaCheckOf(record)} />
      </div>
    );
  }

  const code = verdict.files.filter((f) => !isPipelineRecord(f.path));
  const pipeline = verdict.files.filter((f) => isPipelineRecord(f.path));
  const outsideCount = code.filter((f) => f.status === 'out-of-scope').length;
  const fileWord = code.length === 1 ? 'code file' : 'code files';
  // A commit from before `phase_changes` capture shipped (activity-cards-
  // rework Phase 3, out of scope: back-filling it) has no rows here — say so
  // rather than reporting a fabricated "+0 −0" (rule 0: nothing shown is a
  // fabricated fact). Same rule `DeveloperPanel` follows.
  const hasDiffData = code.some((f) => changes?.get(f.path) !== undefined);
  const totals = code.reduce(
    (sum, f) => {
      const facts = changes?.get(f.path);
      return {
        additions: sum.additions + (facts?.additions ?? 0),
        deletions: sum.deletions + (facts?.deletions ?? 0),
      };
    },
    { additions: 0, deletions: 0 },
  );
  const counts = diffCount(totals.additions, totals.deletions);
  const items = diffLinesItems(hasDiffData, code.length > 0, counts);

  return (
    <div className="space-y-4 text-sm" data-testid="scope-panel">
      <Verdict
        tone={outsideCount === 0 ? 'success' : 'warning'}
        verdict={`Committed ${String(code.length)} ${fileWord}`}
        qualifier={
          outsideCount === 0
            ? ', all in the named functional areas'
            : `, ${String(outsideCount)} outside the named functional areas`
        }
      />
      {(sha !== null || branch !== null) && (
        <p className="font-mono text-xs text-muted-foreground">
          {sha !== null && shortSha(sha)}
          {sha !== null && branch !== null && '  '}
          {branch}
        </p>
      )}
      <Numbers items={items} />

      <div data-testid="scope-files">
        {code.map((file) => {
          const facts = changes?.get(file.path);
          const outside = file.status === 'out-of-scope';
          return (
            <div key={file.path} className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <FileRow
                  path={file.path}
                  {...(facts?.op === undefined ? {} : { op: facts.op })}
                  {...(facts === undefined
                    ? {}
                    : { additions: facts.additions, deletions: facts.deletions })}
                  onOpen={() => {
                    open(file.path);
                  }}
                />
              </div>
              {outside && (
                <OutsideAreas
                  file={file}
                  repositoryId={catalog.repositoryId}
                  repositories={catalog.repositories}
                />
              )}
            </div>
          );
        })}
      </div>

      {pipeline.length > 0 && (
        <Fold title={`${String(pipeline.length)} pipeline records`}>
          <p className="text-xs text-muted-foreground">
            `_rogo/` bookkeeping — assessment docs, plans, per-step trace files.
          </p>
        </Fold>
      )}

      <CoherenceBreachesFold breaches={breaches} />
      <FunctionalAreaFindings check={functionalAreaCheckOf(record)} />
      {dialog}
    </div>
  );
}
