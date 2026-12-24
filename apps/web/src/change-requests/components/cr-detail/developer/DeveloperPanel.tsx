'use client';

// `developer@1` — what the developer actually did to the worktree.
//
// The developer is the first WRITING contract: its deliverable is the
// worktree itself, reported through `submit_file_changes` rather than a
// verdict. Facts before words (rule 5): the verdict sentence, then the
// numbers, then the files themselves — each one a real button (rule 2) onto
// `/changes`' diff, live while the phase is still running. The agent's own
// per-file note rides as a muted second line; its `summary` facts last, under
// "Agent's note" (rule 1). Its deviations from the design, when it states any, under their own
// heading (design-levels-adoption 7.3). Read through the STORED schema: a record written
// before the summaries became lists holds strings, each read as one fact.
//
// Once the step is done (`deriveStepState`, passed in as `stepDone`), the
// files read as they do in the plan panel's Files changed tab: through
// `FilesChanged`, grouped by folder, the payload still the row source and
// joined by path to the phase's `/changes` rows for op and counts. Its own
// totals are off — the numbers line above carries the test count and says
// "diff not captured" rather than a fabricated +0 −0. Before done, and for an
// earlier redo cycle picked for reading, the payload list stays as it was.

import {
  DEVELOPER_DELIVERY,
  type SubmitFileChangesInput,
  storedFileChangesSchema,
} from '@rogo/api-schemas';
import { doerPartsOf } from '@/change-requests/lib/delivery';
import type { FileChangeFacts } from '@/change-requests/lib/fileChanges';
import { isPipelineRecord } from '@/change-requests/lib/fileChanges';
import { Brief } from '@/shared/components/ui/brief';
import { diffCount } from '@/shared/lib/status';
import { FileRow } from '../kit/FileRow';
import { FilesChanged, type FilesChangedRow } from '../kit/FilesChanged';
import { type NumberItem, Numbers } from '../kit/Numbers';
import { useFileDialog } from '../kit/useFileDialog';
import { Verdict } from '../kit/Verdict';
import { DoerObligationLedger } from '../ObligationLedger';
import type { PanelFileProps } from '../panelFileProps';
import { RevisedSection } from '../RevisedParts';
import { AgentNote, Fold, parsePayload } from '../stepPanelKit';
import { ValidationTimeline } from '../ValidationTimeline';

type FileChange = SubmitFileChangesInput['fileChanges'][number];

function verdictSentence(files: readonly FileChange[]): { verdict: string; qualifier: string } {
  const testCount = files.filter((f) => f.isTest).length;
  const fileWord = files.length === 1 ? 'file' : 'files';
  const verdict = `Changed ${String(files.length)} ${fileWord}`;
  if (testCount === 0) return { verdict, qualifier: ' and wrote no tests' };
  const testWord = testCount === 1 ? 'is' : 'are';
  return { verdict, qualifier: `, ${String(testCount)} of them ${testWord} a test` };
}

function touchedAreasOf(record: PanelFileProps['record']): string[] {
  const areas = doerPartsOf(record, DEVELOPER_DELIVERY)?.touchedAreas;
  if (!Array.isArray(areas)) return [];
  return areas.filter((a): a is string => typeof a === 'string');
}

const READY = { kind: 'ready' } as const;

function FileSummary({ file }: { readonly file: FileChange | undefined }) {
  if (file === undefined || file.summary.length === 0) return null;
  return <Brief items={file.summary} muted className="block pl-6 text-xs" />;
}

// The finished step's files: the payload's code files, each joined by path to
// the phase's wire row — git's op and counts when it has them, the agent's
// operation and no counts when it has none.
function finishedRows(
  code: readonly FileChange[],
  changes: ReadonlyMap<string, FileChangeFacts> | undefined,
  phaseId: string | null,
): FilesChangedRow[] {
  return code.map((file) => {
    const facts = changes?.get(file.filePath);
    return {
      path: file.filePath,
      op: facts?.op ?? file.operation,
      isTest: file.isTest,
      phases: phaseId === null ? [] : [phaseId],
      ...(facts === undefined ? {} : { additions: facts.additions, deletions: facts.deletions }),
    };
  });
}

// Today's list, unchanged: the payload's code files in the agent's order.
function PayloadFiles({
  code,
  changes,
  open,
}: {
  readonly code: readonly FileChange[];
  readonly changes: ReadonlyMap<string, FileChangeFacts> | undefined;
  readonly open: (path: string) => void;
}) {
  return (
    <>
      {code.map((file) => {
        const facts = changes?.get(file.filePath);
        return (
          <div key={file.filePath}>
            <FileRow
              path={file.filePath}
              op={file.operation}
              isTest={file.isTest}
              {...(facts === undefined
                ? {}
                : { additions: facts.additions, deletions: facts.deletions })}
              onOpen={() => {
                open(file.filePath);
              }}
            />
            <FileSummary file={file} />
          </div>
        );
      })}
    </>
  );
}

export function DeveloperPanel({
  record,
  changes,
  loadDiff,
  stepDone,
  pastCycle,
  snapshot,
  crId,
  apiUrl,
  accessToken,
}: PanelFileProps) {
  const payload = parsePayload(record, storedFileChangesSchema);
  const { open, dialog } = useFileDialog(changes, loadDiff);
  if (payload === null) return null;

  const files = payload.fileChanges;
  const code = files.filter((f) => !isPipelineRecord(f.filePath));
  const pipeline = files.filter((f) => isPipelineRecord(f.filePath));
  const touchedAreas = touchedAreasOf(record);
  const { verdict, qualifier } = verdictSentence(files);
  const testCount = files.filter((f) => f.isTest).length;
  const finished = stepDone === true && pastCycle !== true;
  const byPath = new Map(code.map((f) => [f.filePath, f]));
  const deferred = payload.deferredSpecs ?? [];
  const deviations = payload.deviations ?? [];
  const unresolved = payload.unresolved ?? [];

  // A phase closed before `phase_changes` capture shipped (activity-cards-
  // rework Phase 3, out of scope: back-filling it) has no rows here at all —
  // `changes` is either absent or empty for every code file. Reporting
  // "+0 −0" then would read as a real fact ("nothing changed") when the truth
  // is "not known"; say so instead (rule 0: nothing shown is a fabricated
  // fact).
  const hasDiffData = code.some((f) => changes?.get(f.filePath) !== undefined);
  const totals = code.reduce(
    (sum, f) => {
      const facts = changes?.get(f.filePath);
      return {
        additions: sum.additions + (facts?.additions ?? 0),
        deletions: sum.deletions + (facts?.deletions ?? 0),
      };
    },
    { additions: 0, deletions: 0 },
  );
  const counts = diffCount(totals.additions, totals.deletions);

  const items: NumberItem[] = [
    { value: files.length, label: files.length === 1 ? 'file' : 'files' },
  ];
  if (hasDiffData) {
    items.push({
      value: (
        <>
          <span className="text-success">{counts.additions}</span>{' '}
          <span className="text-destructive">{counts.deletions}</span>
        </>
      ),
      label: 'lines',
    });
  } else if (code.length > 0) {
    items.push({ value: 'diff', label: 'not captured', tone: 'text-muted-foreground' });
  }
  items.push({ value: testCount, label: testCount === 1 ? 'test file' : 'test files' });
  if (touchedAreas.length > 0) {
    items.push({
      value: touchedAreas.join(', '),
      label: touchedAreas.length === 1 ? 'area' : 'areas',
    });
  }

  return (
    <div className="space-y-4 text-sm" data-testid="developer-panel">
      <AgentNote items={payload.summary} />

      <Verdict
        tone={testCount === 0 ? 'warning' : 'success'}
        verdict={verdict}
        qualifier={qualifier}
      />
      <Numbers items={items} />

      <div data-testid="developer-files">
        {finished && code.length > 0 ? (
          <FilesChanged
            rows={finishedRows(code, changes, record?.phaseId ?? null)}
            state={READY}
            totals={false}
            onOpen={(path) => {
              open(path);
            }}
            renderExtra={(path) => <FileSummary file={byPath.get(path)} />}
          />
        ) : (
          <PayloadFiles code={code} changes={changes} open={open} />
        )}
      </div>

      {/* Specs written in this phase that the developer's sandbox could not run; the required
          verification script runs them (developer-loop-speed-and-judge-convergence 5.4). */}
      {deferred.length > 0 && (
        <div data-testid="developer-deferred-specs">
          <div className="text-xs text-muted-foreground">
            {deferred.length === 1 ? 'Spec' : 'Specs'} left to verification — not run in the
            developer&apos;s sandbox
          </div>
          <ul className="space-y-0.5 text-xs">
            {deferred.map((spec) => (
              <li key={spec} className="font-mono">
                {spec}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Design or plan guidance the code departs from, and why (design-levels-adoption 7.3):
          recorded, never refused, and shown to the code review beside the diff. */}
      {deviations.length > 0 && (
        <div
          className="space-y-1 rounded-md border border-warning/30 bg-warning/10 p-3"
          data-testid="developer-deviations"
        >
          <div className="text-xs font-medium text-warning">
            {deviations.length === 1 ? 'Departs' : `${String(deviations.length)} departures`} from
            the design
          </div>
          <ul className="space-y-1.5 text-xs">
            {deviations.map((deviation) => (
              <li key={deviation.guidance} className="space-y-0.5">
                <div className="font-medium text-foreground">{deviation.guidance}</div>
                <div className="text-foreground">Instead: {deviation.instead}</div>
                <div className="text-muted-foreground">Why: {deviation.why}</div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {unresolved.length > 0 && (
        <div className="space-y-1 rounded-md border p-3" data-testid="developer-unresolved">
          <div className="text-xs font-medium text-foreground">Left open</div>
          <ul className="list-disc space-y-1 pl-4 text-xs text-foreground">
            {unresolved.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}

      {pipeline.length > 0 && (
        <Fold title={`${String(pipeline.length)} pipeline records`}>
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {pipeline.map((f) => (
              <li key={f.filePath} className="font-mono">
                {f.filePath}
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {/* The phase's obligation list — every `_rogo/` item answered, the code review's word
          beside it (design-review-convergence 7.8). */}
      {/* What the run went through before it delivered: refused submits, the ready check, the
          independent judge's rounds (in-session-doer-validation 11.4). Nothing when it went
          through none. */}
      {/* What a revise changed: each part, the failed entries it fixes, and any part outside
          the failed list (obligation-list-review-and-scoped-revision 3.4). Nothing for any
          other run. */}
      <RevisedSection record={record} />

      <ValidationTimeline record={record} folded />

      <DoerObligationLedger
        record={record}
        snapshot={snapshot}
        crId={crId}
        apiUrl={apiUrl}
        accessToken={accessToken}
      />

      {dialog}
    </div>
  );
}
