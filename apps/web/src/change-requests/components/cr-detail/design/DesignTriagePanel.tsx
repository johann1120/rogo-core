'use client';

// `design_triage`, rendered for the person the questions are addressed to.
//
// The triage is the highest-leverage verdict in the pipeline — it decides
// how much design happens — and until now the panel rendered its
// payload as a JSON blob under Technical details. Everything the design-stage
// plan taught it to produce (depth and why, the decision points a design must
// settle, located risks, questions split by who can answer them, decisions
// recorded even at depth `minimal`) was already in `outputData`. Nobody read it.
//
// Order follows what an owner needs to know, loudest first:
//   1. How much design is happening, and how sure is it     — the verdict
//   2. Is it waiting on ME                                  — forRequester
//   3. What must the design settle                          — mustCover
//   4. What could go wrong, and where                       — risks
//   5. Everything the design will figure out itself         — folded

import { isRecord } from '@rogo/api-schemas/primitives';
import { Banner } from '@/shared/components/ui/banner';
import { Pill } from '@/shared/components/ui/pill';
import { AGENT_VOICE, DECISION_SOURCE_CHIP, depthChip } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

// A triage decision is always a proposal — it is promoted to accepted only
// when a design review approves it.
const PROPOSED_CHIP = DECISION_SOURCE_CHIP['default'] ?? 'bg-muted text-muted-foreground';

import { Brief } from '@/shared/components/ui/brief';
import type { ActivityRecordRow } from '../../../lib/snapshotTypes';
import { contractPayload, Fold, isUnfinalized, Section, str, strList } from '../stepPanelKit';

// Depth is the product. Colour it like a verdict, not a tag — the chip carries
// the whole message ("minimal design"), so a paragraph restating it in longer
// words was the loudest thing on a card that had nothing loud to say. The
// colours live in stepPanelKit: the solution design shows the same verdict.

const CONFIDENCE_CHIP: Record<string, string> = {
  low: 'bg-warning/15 text-warning',
  medium: 'bg-muted text-muted-foreground',
  high: 'bg-success/15 text-success',
};

// Map lookups go through a Map, not a bracket index: the payload's `depth` is
// untrusted string data, and a plain object index on it is a prototype-
// pollution sink the lint rule is right to flag.
const CONFIDENCE_INDEX = new Map(Object.entries(CONFIDENCE_CHIP));

function confidenceChip(confidence: string): string {
  return CONFIDENCE_INDEX.get(confidence) ?? 'bg-muted text-muted-foreground';
}

export function DesignTriagePanel({ record }: { readonly record: ActivityRecordRow | null }) {
  const payload = contractPayload(record);
  if (payload === null) {
    // Git-derived done-ness: a step without a committed payload is not done —
    // the card's derived state already says waiting / invalid / ended.
    return (
      <p className="text-sm text-muted-foreground">
        No triage verdict yet — this step hasn&apos;t produced one.
      </p>
    );
  }
  const unfinalized = isUnfinalized(record);

  const verdict = rec(payload['verdict']);
  const depth = str(verdict?.['depth']);
  const confidence = str(verdict?.['confidence']);
  const restated = strList(rec(payload['request'])?.['restated']);
  const mustCover = list(payload['mustCover']);
  const risks = list(payload['risks']);
  const questions = rec(payload['questions']);
  const forRequester = list(questions?.['forRequester']);
  const forDesign = list(questions?.['forDesign']);
  const analyses = list(payload['requiredAnalyses']);
  const decisions = list(payload['decisions']);
  const scope = rec(payload['scopeProposal']);
  const readings = list(rec(payload['rigor'])?.['readings']);
  const blocking = forRequester.filter((q) => q['blocking'] === true);
  const chip = depthChip(depth);

  return (
    <div className="space-y-4 text-sm" data-testid="design-triage-panel">
      <div className="flex flex-wrap items-center gap-2">
        <Pill className={chip}>{depth === '' ? 'no verdict' : `${depth} design`}</Pill>
        {confidence !== '' && (
          <Pill className={confidenceChip(confidence)}>{confidence} confidence</Pill>
        )}
      </div>
      {unfinalized && (
        <Banner tone="warning">
          Verdict accepted but not finalized — the design documents were never rendered and no depth
          was hoisted, so later steps cannot route on this.
        </Banner>
      )}
      <Brief
        items={strList(verdict?.['reason'])}
        muted
        className={cn('block text-xs', AGENT_VOICE)}
      />

      {/* The only thing here that can stop the pipeline. */}
      {blocking.length > 0 && (
        <Section
          title={`Blocking questions for you (${String(blocking.length)})`}
          hint="Design cannot proceed until these are answered."
        >
          <ul className="space-y-2">
            {blocking.map((q, i) => (
              <li
                key={str(q['id'], String(i))}
                className="rounded border border-warning/30 bg-warning/10 p-2"
              >
                <div className="text-foreground">{str(q['question'])}</div>
                {str(q['context']) !== '' && (
                  <div className="mt-0.5 text-xs text-muted-foreground">{str(q['context'])}</div>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {scope !== null && (
        <Section title={`Proposed: ${str(scope['verb'], 'scope change')}`}>
          <Brief items={strList(scope['reason'])} className={cn('block', AGENT_VOICE)} />
          <p className="mt-1 text-xs text-muted-foreground">
            A proposal only — nothing is applied without you.
          </p>
        </Section>
      )}

      {mustCover.length > 0 && (
        <Fold
          title={`What the design must settle (${String(mustCover.length)})`}
          hint="Each is a decision point the design has to answer explicitly."
        >
          <ul className="space-y-1.5">
            {mustCover.map((m, i) => (
              <li key={str(m['id'], String(i))} className="flex gap-2">
                <span className="shrink-0 font-medium text-muted-foreground">{str(m['id'])}</span>
                <div className="min-w-0">
                  <div>{str(m['point'])}</div>
                  {str(m['location']) !== '' && (
                    <div className="font-mono text-xs text-muted-foreground">
                      {str(m['location'])}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {risks.length > 0 && (
        <Section title={`Risks (${String(risks.length)})`}>
          <ul className="space-y-1.5">
            {risks.map((r, i) => (
              <li key={`${str(r['location'])}-${String(i)}`} className="flex items-start gap-2">
                <Pill className="bg-muted text-muted-foreground">{str(r['kind'], 'other')}</Pill>
                <div className="min-w-0">
                  <div>{str(r['risk'])}</div>
                  <div className="font-mono text-xs text-muted-foreground">
                    {str(r['location'])}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {analyses.length > 0 && (
        <Section
          title={`Analyses demanded (${String(analyses.length)})`}
          hint="The design has to perform these, not just mention them."
        >
          <ul className="space-y-1">
            {analyses.map((a, i) => (
              <li key={`${str(a['kind'])}-${String(i)}`}>
                <span className="font-medium">{str(a['kind'])}</span>
                <span className="text-muted-foreground"> on {str(a['target'])}</span>
                {str(a['reason']) !== '' && (
                  <div className="text-xs text-muted-foreground">{str(a['reason'])}</div>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {restated.length > 0 && (
        <Fold title="What it understood the request to be">
          <Brief items={restated} className={cn('block', AGENT_VOICE)} />
        </Fold>
      )}

      {forRequester.length > blocking.length && (
        <Fold
          title={`Non-blocking questions for you (${String(forRequester.length - blocking.length)})`}
          hint="Design proceeds on the stated assumption if you say nothing."
        >
          <ul className="space-y-2">
            {forRequester
              .filter((q) => q['blocking'] !== true)
              .map((q, i) => (
                <li key={str(q['id'], String(i))}>
                  <div>{str(q['question'])}</div>
                  {str(q['assumptionIfUnanswered']) !== '' && (
                    <div className="text-xs text-muted-foreground">
                      Otherwise assumes: {str(q['assumptionIfUnanswered'])}
                    </div>
                  )}
                </li>
              ))}
          </ul>
        </Fold>
      )}

      {forDesign.length > 0 && (
        <Fold
          title={`Questions the design will settle itself (${String(forDesign.length)})`}
          hint="Nobody needs to answer these — they are notes to the designer."
        >
          <ul className="space-y-1">
            {forDesign.map((q, i) => (
              <li key={str(q['id'], String(i))}>
                {str(q['question'])}
                {str(q['location']) !== '' && (
                  <span className="font-mono text-xs text-muted-foreground">
                    {' '}
                    {str(q['location'])}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {decisions.length > 0 && (
        <Fold title={`Decisions recorded (${String(decisions.length)})`}>
          <ul className="space-y-1.5">
            {decisions.map((d, i) => (
              <li key={str(d['id'], String(i))} className="flex items-start gap-2">
                <Pill className={PROPOSED_CHIP}>proposed</Pill>
                <div className="min-w-0">
                  <div>{str(d['title'], str(d['decision']))}</div>
                  {str(d['rationale']) !== '' && (
                    <div className="text-xs text-muted-foreground">{str(d['rationale'])}</div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {readings.length > 0 && (
        <Fold title={`Rigor read per area (${String(readings.length)})`}>
          <ul className="space-y-0.5">
            {readings.map((r, i) => (
              <li key={str(r['area'], String(i))}>
                <span className="font-medium">{str(r['area'])}</span>
                <span className="text-muted-foreground">
                  {' — '}
                  {str(r['rigor'], 'no class declared')}
                </span>
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </div>
  );
}

function rec(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((v): v is Record<string, unknown> => rec(v) !== null)
    : [];
}
