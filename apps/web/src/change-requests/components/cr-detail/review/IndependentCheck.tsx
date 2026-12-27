'use client';

import { countOf, errorMessage, formatDuration, isRecord } from '@rogo/api-schemas/primitives';
import { type ReactNode, useEffect, useMemo, useState } from 'react';

import { Banner } from '@/shared/components/ui/banner';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Pill } from '@/shared/components/ui/pill';
import { BrowserApiError, browserFetch } from '@/shared/lib/browserApi';
import { formatUsageOrLegacy } from '@/shared/lib/formatUsage';
import { AGENT_VOICE, DEFAULT_STATUS_CHIP, reviewCheckChip } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import type {
  ActivityRecordRow,
  ReviewEvidenceSession,
  ReviewEvidenceState,
  ReviewTurnEvidence,
  SessionProvenance,
} from '../../../lib/snapshotTypes';
import { subscriptionRunLine } from '../subscriptionRunLine';
import { ownExperimentTurns } from './reviewFlowModel';

const STATE_LABEL = new Map<ReviewEvidenceState, string>([
  ['observed', 'observed'],
  ['unavailable', 'unavailable'],
  ['interrupted', 'interrupted'],
  ['stale', 'stale'],
  ['timeout', 'timed out'],
]);

const STATE_MEANING = new Map<ReviewEvidenceState, string>([
  [
    'unavailable',
    'The independent check could not run. Nothing was observed, so it supports no claim about this design.',
  ],
  [
    'interrupted',
    'The independent check was interrupted before it finished. What it returned is partial and is not a pass.',
  ],
  [
    'stale',
    'The independent check no longer matches the source it ran against. Its result does not describe the design reviewed here.',
  ],
  [
    'timeout',
    'The independent check ran out of time. It did not finish, so it supports no claim about this design.',
  ],
]);

const PROVENANCE_WORDS = new Map<SessionProvenance, string>([
  ['charged', 'charged'],
  ['estimated', 'API-equivalent estimate at list price, not a charge'],
  ['mixed', 'part charged, part API-equivalent estimate'],
  ['free', 'free'],
  ['unpriced', 'not priced: the cost is unknown'],
]);

export function checkStateLabel(state: ReviewEvidenceState | null): string {
  return state === null ? 'did not run' : (STATE_LABEL.get(state) ?? state);
}

export function provenanceWords(provenance: SessionProvenance | undefined): string {
  return provenance === undefined
    ? 'cost basis not recorded'
    : (PROVENANCE_WORDS.get(provenance) ?? provenance);
}

const PRE =
  'max-h-64 max-w-full overflow-auto whitespace-pre-wrap break-all rounded border bg-muted p-2 font-mono text-xs text-foreground';

function short(sha: string): string {
  return sha.length > 12 ? sha.slice(0, 10) : sha;
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap gap-x-2 gap-y-0.5">
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-xs">{children}</dd>
    </div>
  );
}

function CheckUsage({ session }: { readonly session: ReviewEvidenceSession | null }) {
  if (session === null) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="check-usage-none">
        No session was recorded for this check, so its model, time and cost are not known.
      </p>
    );
  }
  const usage = formatUsageOrLegacy(session.usage, session.apiCostUsd);
  const ranOn = subscriptionRunLine(session.subscription);
  const duration =
    session.durationMs === null ? null : formatDuration(session.durationMs, { style: 'step' });
  return (
    <div
      className="flex flex-wrap gap-x-4 gap-y-1 border-t pt-2 text-xs text-muted-foreground"
      data-testid="check-usage"
      data-provenance={session.provenance ?? 'unknown'}
    >
      <span className="font-medium text-foreground">Independent check usage</span>
      <span>model {session.model ?? 'not recorded'}</span>
      {session.effort !== null && <span>effort {session.effort}</span>}
      {session.harness !== null && <span>{session.harness}</span>}
      {ranOn !== null && <span className="text-warning">{ranOn}</span>}
      {duration !== null && <span>{duration}</span>}
      <span title={usage.tooltip} data-testid="check-usage-amount">
        {usage.text}
      </span>
      <span data-testid="check-usage-basis">{provenanceWords(session.provenance)}</span>
      <span>already counted in this step&apos;s cost</span>
    </div>
  );
}

interface ExperimentCall {
  readonly callId: string;
  readonly input: Record<string, unknown>;
  readonly result: Record<string, unknown>;
}

type ExperimentsRead =
  | { readonly kind: 'loading' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'loaded'; readonly calls: readonly ExperimentCall[]; readonly reason: string };

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function callsOf(body: unknown): ExperimentCall[] {
  const calls = isRecord(body) ? body['calls'] : undefined;
  if (!Array.isArray(calls)) return [];
  return calls
    .filter((call) => isRecord(call))
    .map((call, i) => ({
      callId: text(call['callId']) || `call-${String(i + 1)}`,
      input: isRecord(call['input']) ? call['input'] : {},
      result: isRecord(call['result']) ? call['result'] : {},
    }));
}

function useExperiments(
  asked: boolean,
  crId: string | undefined,
  recordId: string,
  apiUrl: string | undefined,
  accessToken: string | undefined,
): ExperimentsRead | null {
  const [read, setRead] = useState<{ recordId: string; read: ExperimentsRead } | null>(null);
  const api = useMemo(
    () =>
      apiUrl === undefined || accessToken === undefined || crId === undefined
        ? null
        : { apiUrl, accessToken },
    [apiUrl, accessToken, crId],
  );
  useEffect(() => {
    if (!asked || api === null || crId === undefined) return;
    let live = true;
    browserFetch<{ data: unknown }>(
      api,
      `/api/change-requests/${encodeURIComponent(crId)}/attempts/${encodeURIComponent(recordId)}/review-evidence`,
    )
      .then((body) => {
        if (!live) return;
        const reason = isRecord(body.data) ? text(body.data['reason']) : '';
        setRead({ recordId, read: { kind: 'loaded', calls: callsOf(body.data), reason } });
      })
      .catch((error: unknown) => {
        if (!live) return;
        const missing = error instanceof BrowserApiError && error.status === 404;
        setRead({
          recordId,
          read: missing
            ? { kind: 'missing' }
            : {
                kind: 'failed',
                message: errorMessage(error, 'The request failed.'),
              },
        });
      });
    return () => {
      live = false;
    };
  }, [asked, api, crId, recordId]);
  if (!asked) return null;
  const readable = api !== null;
  if (!readable) return { kind: 'failed', message: 'This view cannot read the experiments.' };
  return read !== null && read.recordId === recordId ? read.read : { kind: 'loading' };
}

function EditBody({ edit }: { readonly edit: Record<string, unknown> }) {
  const content = edit['content'];
  if (typeof content === 'string') return <pre className={PRE}>{content}</pre>;
  return (
    <div className="space-y-1">
      <div className="text-xs text-muted-foreground">
        replaced{edit['all'] === true ? ' everywhere' : ''}
      </div>
      <pre className={PRE}>{text(edit['old'])}</pre>
      <div className="text-xs text-muted-foreground">with</div>
      <pre className={PRE}>{text(edit['new'])}</pre>
    </div>
  );
}

function Experiment({ call, index }: { readonly call: ExperimentCall; readonly index: number }) {
  const { input, result } = call;
  const script = text(input['script']);
  const spec = text(input['specPath']);
  const edits = Array.isArray(input['edits']) ? input['edits'].filter((e) => isRecord(e)) : [];
  const exit = result['exitCode'];
  const timedOut = result['timedOut'] === true;
  const output = text(result['output']);
  const snapshot = isRecord(result['snapshot']) ? result['snapshot'] : null;
  const failed = timedOut || (typeof exit === 'number' && exit !== 0);
  return (
    <li className="min-w-0 space-y-1.5 rounded border p-2" data-testid="check-experiment">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
        <span className="text-muted-foreground">Experiment {index + 1}</span>
        <code className="min-w-0 break-all font-mono">
          {script === '' ? `spec ${spec}` : `script ${script}`}
        </code>
        {typeof exit === 'number' && (
          <Pill className={failed ? 'bg-warning/15 text-warning' : DEFAULT_STATUS_CHIP}>
            exit {exit}
          </Pill>
        )}
        {timedOut && <Pill className="bg-warning/15 text-warning">timed out</Pill>}
        {result['truncated'] === true && <span className="text-muted-foreground">output cut</span>}
      </div>
      {snapshot !== null && (
        <div className="break-all text-xs text-muted-foreground">
          ran on source {short(text(snapshot['head']))} · tree {short(text(snapshot['tree']))}
        </div>
      )}
      {edits.length > 0 && (
        <Disclosure
          summary={`Simulated inputs and test edits (${String(edits.length)})`}
          summaryClassName="w-fit text-xs text-muted-foreground hover:text-foreground"
          data-testid="check-experiment-edits"
        >
          <ul className="mt-1 space-y-2">
            {edits.map((edit, i) => (
              <li key={`${text(edit['path'])}-${String(i)}`} className="min-w-0 space-y-1">
                <code className="break-all font-mono text-xs">{text(edit['path'])}</code>
                <EditBody edit={edit} />
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
      {output === '' ? (
        <p className="text-xs text-muted-foreground">It printed nothing.</p>
      ) : (
        <pre className={PRE} data-testid="check-experiment-output">
          {output}
        </pre>
      )}
    </li>
  );
}

function Experiments({ read }: { readonly read: ExperimentsRead }) {
  if (read.kind === 'loading') {
    return (
      <p className="text-xs text-muted-foreground" data-testid="check-experiments-loading">
        Reading the experiments…
      </p>
    );
  }
  if (read.kind === 'missing') {
    return (
      <p className="text-xs text-muted-foreground" data-testid="check-experiments-missing">
        No experiments are stored for this check.
      </p>
    );
  }
  if (read.kind === 'failed') {
    return (
      <Banner tone="destructive" className="text-xs" data-testid="check-experiments-failed">
        The experiments could not be read: {read.message}
      </Banner>
    );
  }
  return (
    <div className="space-y-2" data-testid="check-experiments">
      {read.reason !== '' && (
        <p className="break-words text-xs text-muted-foreground">{read.reason}</p>
      )}
      {read.calls.length === 0 ? (
        <p className="text-xs text-muted-foreground">The check returned no experiments.</p>
      ) : (
        <ul className="space-y-2">
          {read.calls.map((call, i) => (
            <Experiment key={call.callId} call={call} index={i} />
          ))}
        </ul>
      )}
    </div>
  );
}

function CheckBody({
  record,
  evidence,
  crId,
  apiUrl,
  accessToken,
  delivery,
}: {
  readonly record: ActivityRecordRow;
  readonly evidence: ReviewTurnEvidence;
  readonly crId: string | undefined;
  readonly apiUrl: string | undefined;
  readonly accessToken: string | undefined;
  readonly delivery: ReactNode;
}) {
  const [asked, setAsked] = useState(false);
  const read = useExperiments(asked, crId, record.id, apiUrl, accessToken);
  const meaning = STATE_MEANING.get(evidence.state);
  const pins = evidence.source === null ? [] : Object.entries(evidence.source.pins);
  return (
    <>
      {meaning !== undefined && (
        <Banner tone="warning" className="text-xs" data-testid="check-not-evidence">
          {meaning}
        </Banner>
      )}
      {evidence.summary !== '' && (
        <div className="space-y-0.5">
          <div className="text-xs text-muted-foreground">
            {evidence.state === 'observed' ? 'What it checked and saw' : 'What it said'}
          </div>
          <p
            className={cn('max-h-64 overflow-auto whitespace-pre-wrap break-words', AGENT_VOICE)}
            data-testid="check-summary"
          >
            {evidence.summary}
          </p>
        </div>
      )}
      <dl className="space-y-1">
        <Fact label="Design checked">{delivery}</Fact>
        <Fact label="Source revision">
          {evidence.source === null ? (
            'not recorded'
          ) : (
            <span className="break-all font-mono" title={evidence.source.head}>
              {short(evidence.source.head)} · tree {short(evidence.source.tree)}
              {pins.length > 0 &&
                ` · ${countOf(pins.length, 'pinned repository', 'pinned repositories')}`}
            </span>
          )}
        </Fact>
        <Fact label="Experiments returned">{String(evidence.experiments)}</Fact>
        <Fact label="Limits">
          Each experiment ran in a throwaway copy with no network. Output is cut to a fixed size and
          secrets are removed. An observed check says the experiments ran, not that the design is
          right.
        </Fact>
      </dl>
      {evidence.evidenceId !== null && (
        <Disclosure
          className="min-w-0 rounded border"
          summaryClassName="px-2 py-1.5 text-xs text-muted-foreground"
          summary={`Experiments (${String(evidence.experiments)})`}
          onToggle={(open) => {
            if (open) setAsked(true);
          }}
          data-testid="check-experiments-fold"
        >
          <div className="min-w-0 border-t p-2">{read !== null && <Experiments read={read} />}</div>
        </Disclosure>
      )}
      <CheckUsage session={evidence.session} />
    </>
  );
}

export function IndependentCheck({
  record,
  crId,
  apiUrl,
  accessToken,
  delivery,
}: {
  readonly record: ActivityRecordRow;
  readonly crId?: string | undefined;
  readonly apiUrl?: string | undefined;
  readonly accessToken?: string | undefined;
  readonly delivery?: ReactNode;
}) {
  const evidence = record.reviewTurn?.evidence ?? null;
  const state = evidence?.state ?? null;
  return (
    <section
      className="min-w-0 space-y-2 rounded border p-2"
      data-testid="independent-check"
      data-state={state ?? 'none'}
    >
      <h3 className="flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
        <span>Independent check</span>
        <Pill className={reviewCheckChip(state ?? 'none')} data-testid="check-state">
          {checkStateLabel(state)}
        </Pill>
      </h3>
      <p className="text-xs text-muted-foreground">
        A separate session that tests the design before the review reads it. It is not the
        reviewer&apos;s own work.
      </p>
      {evidence === null ? (
        <p className="text-xs" data-testid="check-none">
          No independent check ran before this review. The verdict rests on the reviewer&apos;s own
          reading and experiments.
        </p>
      ) : (
        <CheckBody
          record={record}
          evidence={evidence}
          crId={crId}
          apiUrl={apiUrl}
          accessToken={accessToken}
          delivery={delivery ?? evidence.deliveryId}
        />
      )}
    </section>
  );
}

export function OwnExperiments({ record }: { readonly record: ActivityRecordRow }) {
  const turns = ownExperimentTurns(record);
  return (
    <section
      className="min-w-0 space-y-1 rounded border p-2"
      data-testid="own-experiments"
      data-count={turns.length}
    >
      <h3 className="text-xs font-medium text-muted-foreground">Reviewer&apos;s own experiments</h3>
      {turns.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {record.transcript === undefined
            ? 'The transcript of this review is not loaded, so its own experiments are not listed.'
            : 'The reviewer ran no experiments of its own in this session.'}
        </p>
      ) : (
        <p className="text-xs">
          The reviewer ran {countOf(turns.length, 'experiment')} itself while reviewing (transcript{' '}
          {turns.length === 1 ? 'turn' : 'turns'} {[...new Set(turns)].join(', ')}). They are part
          of its own session and cost, and are listed on the Transcript tab.
        </p>
      )}
    </section>
  );
}
