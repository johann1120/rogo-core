'use client';

// `detailed_design`, rendered as the change it lists (_plans/mvp-rework/07-design-split.md): the
// approved high-level design taken file by file and artifact by artifact. What a reader needs,
// loudest first — the files, grouped by the functional area they land in; what is not a path; the
// areas the detail lands in that no high-level component names (computed, for the reviewer, never
// a refusal) — then the narrative, the verification and the analyses, folded.

import { isRecord } from '@rogo/api-schemas/primitives';
import type { ReactNode } from 'react';
import { revisedPartsOf } from '@/change-requests/lib/reviseStamps';
import { Brief } from '@/shared/components/ui/brief';
import { Pill } from '@/shared/components/ui/pill';
import { AGENT_VOICE, areaStatusChip } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { runTreeReader } from '../../lib/runTree';
import type { ActivityRecordRow, CrSnapshot } from '../../lib/snapshotTypes';
import { RequirementChip } from './kit/RequirementChip';
import { DoerObligationLedger } from './ObligationLedger';
import { RevisedSection } from './RevisedParts';
import { AgentNote, contractPayload, Fold, Highlights, str, strList } from './stepPanelKit';
import { ValidationTimeline } from './ValidationTimeline';

const MUTED = 'bg-muted text-muted-foreground';
const WARNING = 'bg-warning/15 text-warning';
const UNMAPPED = 'unmapped';
const NOT_PLACED = 'Not placed';

type Row = Record<string, unknown>;

function list(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter((v): v is Row => isRecord(v)) : [];
}

function areaLabel(area: string): string {
  return area === UNMAPPED ? 'Unmapped' : area;
}

/** The files by the functional area each lands in — a file in two areas under each. */
export function filesByArea(files: readonly Row[]): { area: string; files: Row[] }[] {
  const groups = new Map<string, Row[]>();
  for (const file of files) {
    const areas = strList(file['areas']);
    for (const area of areas.length === 0 ? [NOT_PLACED] : areas) {
      groups.set(area, [...(groups.get(area) ?? []), file]);
    }
  }
  return [...groups].map(([area, grouped]) => ({ area, files: grouped }));
}

/** The areas a file or artifact lands in that no high-level component names, `unmapped` aside. */
export function areasBeyond(
  lines: readonly Row[],
  highLevelAreas: ReadonlySet<string> | null,
): string[] {
  if (highLevelAreas === null) return [];
  return [
    ...new Set(
      lines
        .flatMap((line) => strList(line['areas']))
        .filter((area) => area !== UNMAPPED && !highLevelAreas.has(area)),
    ),
  ];
}

// The areas the latest high-level design's components land in; null when the snapshot has none.
function highLevelAreasOf(snapshot: CrSnapshot | undefined): ReadonlySet<string> | null {
  // The current run's design (`runTree.ts`).
  const design =
    snapshot === undefined
      ? undefined
      : runTreeReader(snapshot)
          .currentRunRecords(null)
          .findLast((r) => r.activityType === 'solution_architect');
  const payload = contractPayload(design ?? null);
  if (payload === null) return null;
  return new Set(list(payload['components']).flatMap((c) => strList(c['areas'])));
}

export function DetailedDesignPanel({
  record,
  snapshot,
  crId,
  apiUrl,
  accessToken,
  afterNote,
}: {
  readonly record: ActivityRecordRow | null;
  readonly snapshot?: CrSnapshot | undefined;
  readonly crId?: string | undefined;
  readonly apiUrl?: string | undefined;
  readonly accessToken?: string | undefined;
  // The design panel's members and consolidator, right under the agent's note.
  readonly afterNote?: ReactNode;
}) {
  const payload = contractPayload(record);
  if (payload === null) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground" data-testid="detailed-design-empty">
          No detailed design yet — this step hasn&apos;t produced one.
        </p>
        {afterNote}
      </div>
    );
  }

  const files = list(payload['files']);
  const artifacts = list(payload['otherArtifacts']);
  const verification = list(payload['verification']);
  const openQuestions = list(payload['openQuestions']);
  const blocking = openQuestions.filter((q) => q['blocking'] === true);
  const groups = filesByArea(files);
  // A detail with a functional area list (15-functional-domain-gates) shows the list: a line
  // outside it is refused, so nothing is "beyond". A detail from before keeps the computed section.
  const functionalAreas = Array.isArray(payload['functionalAreas'])
    ? list(payload['functionalAreas'])
    : null;
  const beyond =
    functionalAreas === null
      ? areasBeyond([...files, ...artifacts], highLevelAreasOf(snapshot))
      : [];
  const newFiles = files.filter((f) => str(f['status']) === 'new').length;
  const removed = files.filter((f) => str(f['status']) === 'removed').length;

  return (
    <div className="space-y-4 text-sm" data-testid="detailed-design-panel">
      <AgentNote items={strList(payload['summary'])} />
      {/* The design panel that made it — its members and consolidator — right under the note. */}
      {afterNote}

      <Highlights>
        <Pill className={MUTED}>
          {files.length} file{files.length === 1 ? '' : 's'}
        </Pill>
        {newFiles > 0 && <Pill className={MUTED}>{newFiles} new</Pill>}
        {removed > 0 && <Pill className={MUTED}>{removed} removed</Pill>}
        {artifacts.length > 0 && (
          <Pill className={MUTED}>
            {artifacts.length} other artifact{artifacts.length === 1 ? '' : 's'}
          </Pill>
        )}
        {beyond.length > 0 && (
          <Pill className={WARNING} data-testid="beyond-highlight">
            <span aria-hidden="true">⚠ </span>
            {beyond.length} area{beyond.length === 1 ? '' : 's'} beyond the high-level design
          </Pill>
        )}
        {blocking.length > 0 && (
          <Pill className={WARNING}>
            <span aria-hidden="true">⚠ </span>
            {blocking.length} blocking question{blocking.length === 1 ? '' : 's'}
          </Pill>
        )}
      </Highlights>

      {/* Below here, everything is folded: the highlights above carry every warning in it. */}

      <div data-testid="files-by-area">
        <Fold title={`Files (${String(files.length)})`}>
          <div className="space-y-3">
            {groups.map((group) => (
              <div key={group.area} data-testid={`area-${group.area}`}>
                <div className="text-xs font-medium text-muted-foreground">
                  {areaLabel(group.area)}
                </div>
                <ul className="space-y-1">
                  {group.files.map((file) => (
                    <li key={`${group.area}-${str(file['path'])}`} className="space-y-0.5">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <code className="font-mono text-xs">{str(file['path'])}</code>
                        <Pill className={MUTED}>{str(file['status'])}</Pill>
                        <span className="text-xs text-muted-foreground">
                          {strList(file['components']).join(', ')}
                        </span>
                      </div>
                      <Brief items={strList(file['change'])} className="text-xs" />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </Fold>
      </div>

      {artifacts.length > 0 && (
        <div data-testid="other-artifacts">
          <Fold title={`Other artifacts (${String(artifacts.length)})`}>
            <ul className="space-y-1">
              {artifacts.map((artifact) => (
                <li key={`${str(artifact['kind'])}-${str(artifact['name'])}`}>
                  <Pill className={MUTED}>{str(artifact['kind'])}</Pill>{' '}
                  <span className="font-medium">{str(artifact['name'])}</span>
                  <Brief items={strList(artifact['change'])} className="text-xs" />
                </li>
              ))}
            </ul>
          </Fold>
        </div>
      )}

      {functionalAreas !== null && functionalAreas.length > 0 && (
        <div data-testid="functional-area-list">
          <Fold title={`Functional areas (${String(functionalAreas.length)})`}>
            <ul className="mt-1 space-y-0.5">
              {functionalAreas.map((entry) => {
                const status = str(entry['status']);
                return (
                  <li key={str(entry['functionalAreaId'])} className="flex flex-wrap gap-1.5">
                    <span className="font-mono text-xs">{str(entry['functionalAreaId'])}</span>
                    {status !== 'existing' && (
                      <Pill className={areaStatusChip(status)}>{status}</Pill>
                    )}
                    <span className="text-xs text-muted-foreground">
                      {str(entry['role'])}
                      {str(entry['dir']) === '' ? '' : ` · ${str(entry['dir'])}`}
                    </span>
                  </li>
                );
              })}
            </ul>
          </Fold>
        </div>
      )}

      {beyond.length > 0 && (
        <div data-testid="areas-beyond">
          <Fold title={`Areas beyond the high-level design (${String(beyond.length)})`}>
            <p className="text-xs text-muted-foreground">
              The detail lands here; no high-level component names these areas.
            </p>
            <ul className="mt-1 flex flex-wrap gap-1.5">
              {beyond.map((area) => (
                <li key={area}>
                  <Pill className={WARNING}>{area}</Pill>
                </li>
              ))}
            </ul>
          </Fold>
        </div>
      )}

      {revisedPartsOf(record) !== null && (
        <Fold title="What the revise changed">
          <RevisedSection record={record} />
        </Fold>
      )}
      <ValidationTimeline record={record} folded />
      <DoerObligationLedger
        record={record}
        snapshot={snapshot}
        crId={crId}
        apiUrl={apiUrl}
        accessToken={accessToken}
        collapsed
      />

      {str(payload['narrative']) !== '' && (
        <Fold title="How it works, in full">
          <p className={cn('whitespace-pre-wrap', AGENT_VOICE)}>{str(payload['narrative'])}</p>
        </Fold>
      )}

      {verification.length > 0 && (
        <Fold title={`How it will be verified (${String(verification.length)})`}>
          <ul className="space-y-1">
            {verification.map((v, i) => (
              <li key={`${String(i)}-${str(v['requirementId'])}`}>
                <RequirementChip id={str(v['requirementId'])} snapshot={snapshot} />{' '}
                <Pill className={MUTED}>{str(v['method'])}</Pill> {str(v['strategy'])}
                {strList(v['specs']).length > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {' '}
                    — {strList(v['specs']).join(', ')}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {openQuestions.length > 0 && (
        <Fold title={`Open questions (${String(openQuestions.length)})`}>
          <ul className="space-y-1">
            {openQuestions.map((q, i) => (
              <li key={`${String(i)}-${str(q['question'])}`}>
                {q['blocking'] === true && <Pill className={WARNING}>blocking</Pill>}{' '}
                {str(q['question'])}
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </div>
  );
}
