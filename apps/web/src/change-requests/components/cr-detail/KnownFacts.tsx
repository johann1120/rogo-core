'use client';

// The change request's known facts (verified-review-cycle 10.1, 10.3; `_docs/features/known-facts.md`),
// in the page header beside its areas: each fact a document gave when it showed one of this change
// request's claims wrong — the document's own words, where they are, and the claim — for a person
// to accept (every later change request touching its functional area is then told it, and the
// next one writes it into `_rogo/facts/`) or decline; and each accepted fact a run of this change
// request found its own source no longer says, for a person to retire or keep. Nothing renders
// while there is none.

import type { KnownFactWire } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useId, useState } from 'react';

import {
  decideKnownFact,
  decideKnownFactRetirement,
  fetchCrKnownFacts,
  type KnownFactsApi,
} from '@/change-requests/features/known-facts/api';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { Pill } from '@/shared/components/ui/pill';
import { Textarea } from '@/shared/components/ui/textarea';
import { knownFactStatusChip } from '@/shared/lib/status';

const STATUS_WORD: Readonly<Record<KnownFactWire['status'], string>> = {
  proposed: 'proposed',
  accepted: 'accepted',
  declined: 'declined',
  retirement_flagged: 'flagged for retirement',
  retired: 'retired',
};

const HANDOFF_WORD: Readonly<Record<KnownFactWire['handoff']['state'], string | null>> = {
  none: null,
  pending: 'waiting for the next change request in its area to write it',
  claimed: 'being written by a change request',
  persisted: 'written into the repository',
};

function placeOf(fact: KnownFactWire): string {
  const { path, line } = fact.source;
  return line === undefined ? path : `${path}:${String(line)}`;
}

type Decide = (
  fact: KnownFactWire,
  act:
    | { kind: 'decision'; decision: 'accept' | 'decline'; statement?: string; area?: string }
    | { kind: 'retirement'; decision: 'retire' | 'keep' },
) => Promise<void>;

function ProposedActions({
  fact,
  busy,
  onDecide,
}: {
  readonly fact: KnownFactWire;
  readonly busy: boolean;
  readonly onDecide: Decide;
}) {
  const [editing, setEditing] = useState(false);
  const [statement, setStatement] = useState(fact.statement);
  const [area, setArea] = useState(fact.functionalArea);
  const statementId = useId();
  const areaId = useId();
  const edits = {
    ...(statement.trim() !== fact.statement && { statement: statement.trim() }),
    ...(area.trim() !== fact.functionalArea && { area: area.trim() }),
  };
  return (
    <div className="flex flex-col gap-2">
      {editing && (
        <div className="flex flex-col gap-3">
          <Field>
            <Label htmlFor={statementId}>Fact</Label>
            <Textarea
              id={statementId}
              value={statement}
              rows={3}
              maxLength={400}
              onChange={(event) => {
                setStatement(event.target.value);
              }}
            />
            <FieldHint>
              What every later change request is told. The source's words stay as quoted.
            </FieldHint>
          </Field>
          <Field>
            <Label htmlFor={areaId}>Functional area</Label>
            <Input
              id={areaId}
              value={area}
              onChange={(event) => {
                setArea(event.target.value);
              }}
            />
            <FieldHint>The change requests touching this area are told the fact.</FieldHint>
          </Field>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="success"
          disabled={busy || statement.trim() === '' || area.trim() === ''}
          data-testid="known-fact-accept"
          onClick={() => {
            void onDecide(fact, { kind: 'decision', decision: 'accept', ...edits });
          }}
        >
          Accept
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          data-testid="known-fact-decline"
          onClick={() => {
            void onDecide(fact, { kind: 'decision', decision: 'decline' });
          }}
        >
          Decline
        </Button>
        {!editing && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setEditing(true);
            }}
          >
            Edit before accepting
          </Button>
        )}
      </div>
    </div>
  );
}

function FlaggedActions({
  fact,
  busy,
  onDecide,
}: {
  readonly fact: KnownFactWire;
  readonly busy: boolean;
  readonly onDecide: Decide;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        size="sm"
        variant="destructive"
        disabled={busy}
        data-testid="known-fact-retire"
        onClick={() => {
          void onDecide(fact, { kind: 'retirement', decision: 'retire' });
        }}
      >
        Retire
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        data-testid="known-fact-keep"
        onClick={() => {
          void onDecide(fact, { kind: 'retirement', decision: 'keep' });
        }}
      >
        Keep
      </Button>
    </div>
  );
}

function FactItem({
  fact,
  busy,
  error,
  onDecide,
}: {
  readonly fact: KnownFactWire;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onDecide: Decide;
}) {
  const handoff = fact.status === 'accepted' ? HANDOFF_WORD[fact.handoff.state] : null;
  return (
    <li className="flex flex-col gap-1.5" data-testid="known-fact" data-status={fact.status}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Pill className={knownFactStatusChip(fact.status)}>{STATUS_WORD[fact.status]}</Pill>
        <span className="font-mono text-xs text-muted-foreground">{fact.functionalArea}</span>
        {handoff !== null && <span className="text-xs text-muted-foreground">· {handoff}</span>}
      </div>
      <p className="text-foreground">{fact.statement}</p>
      <p className="text-xs text-muted-foreground">
        From <span className="font-mono">{placeOf(fact)}</span>
        {fact.origin.claimStatement === ''
          ? ''
          : `, which showed wrong: “${fact.origin.claimStatement}”`}
      </p>
      <Disclosure summary="The source's words" summaryClassName="text-xs text-muted-foreground">
        <blockquote className="mt-1 whitespace-pre-wrap border-l pl-2 text-xs text-muted-foreground">
          {fact.source.quote}
        </blockquote>
      </Disclosure>
      {fact.retirement !== null && fact.status === 'retirement_flagged' && (
        <p className="text-xs text-destructive" data-testid="known-fact-retirement">
          {fact.retirement.reason}
        </p>
      )}
      {fact.status === 'proposed' && (
        <ProposedActions fact={fact} busy={busy} onDecide={onDecide} />
      )}
      {fact.status === 'retirement_flagged' && (
        <FlaggedActions fact={fact} busy={busy} onDecide={onDecide} />
      )}
      {error !== null && <FieldHint tone="error">{error}</FieldHint>}
    </li>
  );
}

/** The facts as listed, with their decisions; a spec renders this with a fixed list. */
export function KnownFactList({
  facts,
  onDecide,
  busyId = null,
  errors = {},
}: {
  readonly facts: readonly KnownFactWire[];
  readonly onDecide: Decide;
  readonly busyId?: string | null;
  readonly errors?: Readonly<Record<string, string>>;
}) {
  if (facts.length === 0) return null;
  const waiting = facts.filter(
    (fact) => fact.status === 'proposed' || fact.status === 'retirement_flagged',
  ).length;
  return (
    <section
      className="flex flex-col gap-3 rounded-lg border bg-card p-4 text-sm"
      data-testid="cr-known-facts"
    >
      <div className="flex flex-col gap-0.5">
        <h2 className="text-sm font-medium text-foreground">
          Known facts ({String(facts.length)})
        </h2>
        <p className="text-xs text-muted-foreground">
          {waiting > 0
            ? `${String(waiting)} waiting on you. A document showed a claim of this change request wrong; an accepted fact is told to every later change request in its area.`
            : 'A document showed a claim of this change request wrong; an accepted fact is told to every later change request in its area.'}
        </p>
      </div>
      <ul className="flex flex-col gap-4">
        {facts.map((fact) => (
          <FactItem
            key={fact.id}
            fact={fact}
            busy={busyId === fact.id}
            error={errors[fact.id] ?? null}
            onDecide={onDecide}
          />
        ))}
      </ul>
    </section>
  );
}

// The decision as the api takes it.
function decided(
  api: KnownFactsApi,
  fact: KnownFactWire,
  act: Parameters<Decide>[1],
): Promise<KnownFactWire> {
  if (act.kind === 'retirement') {
    return decideKnownFactRetirement(api, fact.id, { decision: act.decision });
  }
  return decideKnownFact(api, fact.id, {
    decision: act.decision,
    ...(act.statement !== undefined && { statement: act.statement }),
    ...(act.area !== undefined && { functionalArea: act.area }),
  });
}

function withoutKey(
  record: Readonly<Record<string, string>>,
  key: string,
): Readonly<Record<string, string>> {
  return Object.fromEntries(Object.entries(record).filter(([one]) => one !== key));
}

/** The change request's known facts, read once per `refreshKey` and after each decision. */
export function CrKnownFacts({
  api,
  changeRequestId,
  refreshKey,
}: {
  readonly api: KnownFactsApi;
  readonly changeRequestId: string;
  // Changes when anything that can propose or flag a fact may have happened (a record moved).
  readonly refreshKey: string;
}) {
  const [facts, setFacts] = useState<readonly KnownFactWire[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const { apiUrl, accessToken } = api;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `refreshKey` is the trigger — a record that moved may have proposed or flagged a fact
  useEffect(() => {
    const controller = new AbortController();
    fetchCrKnownFacts({ apiUrl, accessToken }, changeRequestId, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setFacts(data);
      },
      () => {
        // Kept as it was: the facts are beside the change request, never in its way.
      },
    );
    return () => {
      controller.abort();
    };
  }, [apiUrl, accessToken, changeRequestId, refreshKey]);

  const onDecide: Decide = async (fact, act) => {
    setBusyId(fact.id);
    const outcome = await decided({ apiUrl, accessToken }, fact, act).then(
      (next) => ({ next }),
      (error: unknown) => ({ error: errorMessage(error) }),
    );
    setBusyId(null);
    if ('next' in outcome) {
      setFacts((current) =>
        current.map((one) => (one.id === outcome.next.id ? outcome.next : one)),
      );
      setErrors((current) => withoutKey(current, fact.id));
    } else {
      setErrors((current) => ({ ...current, [fact.id]: outcome.error }));
    }
  };

  return <KnownFactList facts={facts} onDecide={onDecide} busyId={busyId} errors={errors} />;
}
