'use client';

// `solution_architect`, rendered as a design document rather than a payload.
//
// This is the largest structured output in the pipeline — approach, components
// with their citations, the requirement→component trace spine, alternatives
// with tradeoffs, STRIDE / failure-mode / capacity analyses, derived
// requirements, verification strategy — and the panel showed it as JSON. The
// trace spine in particular is the point of the whole design stage: every
// requirement lands on a component, every component cites real code, and any
// requirement that lands nowhere is the first thing a reviewer must see.
//
// Order follows what a reviewer needs, loudest first: what gets built, is
// every requirement covered, what is blocking them right now — then the
// engineering detail, folded, cheapest-to-skip last. The code map (architect-
// grooms-the-code-map Phase 2/3) rides along at both ends: a warning chip up
// top says how many areas this design would create or amend, an area pill
// per area a component lands in says where it lands (a component can span
// more than one), and the proposal itself — the thing approval writes into
// the code map (an entry on the central list `_rogo/functional-area-list.yaml`
// and a folder policy pointing at it, or in an older-format repository the
// folder's own `_rogo/policy.yaml`), setting the rigor and sensitivity floor
// for every future change to that folder — sits in its own fold, because it
// is a review job for the design reviewer, not something a reader must scroll
// through to find the components.

import { SOLUTION_DESIGN_DELIVERY } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import type { ReactNode } from 'react';
import { MermaidBlock } from '@/change-requests/components/design-review/MermaidBlock';
import type { MermaidRedlineBlock } from '@/change-requests/components/design-review/reviewTypes';
import { doerPartsOf } from '@/change-requests/lib/delivery';
import { revisedPartsOf } from '@/change-requests/lib/reviseStamps';
import { Brief } from '@/shared/components/ui/brief';
import { Facts } from '@/shared/components/ui/facts';
import { Pill } from '@/shared/components/ui/pill';
import { AGENT_VOICE, changeChip, depthChip, severityChip } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import type { ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';
import { RequirementChip } from '../kit/RequirementChip';
import { RequirementRefs } from '../kit/RequirementRefs';
import { DoerObligationLedger } from '../ObligationLedger';
import { RevisedSection } from '../RevisedParts';
import {
  AgentNote,
  Citations,
  contractPayload,
  Fold,
  Highlights,
  PlainList,
  RowDetails,
  Section,
  str,
  strList,
} from '../stepPanelKit';
import { ValidationTimeline } from '../ValidationTimeline';
import { ExperimentList, experimentsOf } from './ExperimentList';

const MUTED = 'bg-muted text-muted-foreground';
const WARNING = 'bg-warning/15 text-warning';
const UNMAPPED = 'unmapped';
// The tone for an area this design's OWN map proposal touches (new or
// amended) — distinct from a plain declared area (muted) and from `unmapped`
// (warning): it is neither an ordinary fact nor a problem, it is a claim this
// design is making about the map itself.
const MAP_CHANGE_TONE = 'bg-accent/15 text-accent';

const CHANGE_ORDER = ['new', 'modified', 'removed'] as const;

// `crId`/`apiUrl`/`accessToken` always travel together (what `CitationChip`
// needs to fetch a file) — bundled into one prop past this point so the
// component tree threads one thing, not three.
interface FileAccess {
  readonly crId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
}

// "2 new · 1 modified" — only the categories that occur, in that order.
// Lives in the `title` attribute (a tooltip), not the chip itself: the chip's
// job is the total count, the breakdown is one hover away.
function componentChangeBreakdown(components: readonly Record<string, unknown>[]): string {
  const counts = new Map<string, number>();
  for (const c of components) {
    const change = str(c['change']);
    counts.set(change, (counts.get(change) ?? 0) + 1);
  }
  return CHANGE_ORDER.map((k) => {
    const n = counts.get(k) ?? 0;
    return n === 0 ? null : `${String(n)} ${k}`;
  })
    .filter((part): part is string => part !== null)
    .join(' · ');
}

// How many components have no home (`unmapped`), as the design's record saved it
// (`unmappedComponents`, counted by its `toOutput` off the payload it stored) — null when the record
// saved none, or when what the panel shows is a draft's `submitted` rather than that stored
// payload; the panel then counts the components itself.
function savedUnmappedCount(record: ActivityRecordRow | null): number | null {
  const delivery = doerPartsOf(record, SOLUTION_DESIGN_DELIVERY);
  if (delivery === null || !isRecord(delivery.read.payloads.stored)) return null;
  const saved: unknown = delivery.unmappedComponents;
  return typeof saved === 'number' ? saved : null;
}

export function SolutionDesignPanel({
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
  // `contractPayload`, NOT `outputData.payload`. `payload` is written at
  // finalize, which happens after the owner resolves the ticket — so while the
  // step is parked on them it is always null, and this panel told the owner
  // "No design yet" about a design that was sitting right there in
  // `submitted`, waiting for the sign-off it was asking for.
  const payload = contractPayload(record);
  if (payload === null) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          No design yet — this step hasn&apos;t produced one.
        </p>
        {afterNote}
      </div>
    );
  }

  const depth = str(payload['depth']);
  const approach = rec(payload['approach']);
  const diagrams = list(approach?.['diagrams']);
  const components = list(payload['components']);
  // The map changes this design asks for: its functional area list's new and amended entries
  // (15-functional-domain-gates), shown as the map proposal rows a design from before it carried.
  const mapProposal = mapChangesOf(payload);
  const alternatives = list(payload['alternatives']);
  const risks = list(payload['risks']);
  const highRisks = risks.filter((r) => str(r['severity']) === 'high');
  const tried = experimentsOf(doerPartsOf(record, SOLUTION_DESIGN_DELIVERY)?.experiments);
  const openQuestions = list(payload['openQuestions']);
  const blockingQuestions = openQuestions.filter((q) => q['blocking'] === true);
  const nonBlockingQuestions = openQuestions.filter((q) => q['blocking'] !== true);
  const derived = list(payload['derivedRequirements']);
  const verification = list(payload['verification']);
  const decisions = list(payload['decisions']);
  const interfaces = list(payload['interfaceChanges']);
  const dataModel = list(payload['dataModelChanges']);
  const notAddressed = list(payload['notAddressed']);
  const goals = strList(payload['goals']);
  const nonGoals = strList(payload['nonGoals']);
  const mustCoverEcho = list(payload['mustCoverEcho']);
  const assumptions = rec(payload['assumptions']);
  const analyses = rec(payload['analyses']);
  const strideRows = list(analyses?.['strideRows']);
  const failureMatrix = list(analyses?.['failureMatrix']);
  const capacityMath = list(analyses?.['capacityMath']);

  // Every area id this design's OWN proposal touches — adding it fresh, or
  // amending its definition or a folder's pointer to it. Either way,
  // approving this design changes the map there, so a component landing
  // there wears the same distinct tone regardless of which kind of change it
  // is.
  const mapChangeAreas = new Set(
    mapProposal.map((entry) => str(entry['functionalArea'])).filter((id) => id !== ''),
  );
  const unmapped =
    savedUnmappedCount(record) ??
    components.filter((c) => strList(c['areas']).includes(UNMAPPED)).length;
  const fileAccess: FileAccess | undefined =
    crId !== undefined && apiUrl !== undefined && accessToken !== undefined
      ? { crId, apiUrl, accessToken }
      : undefined;

  return (
    <div className="space-y-4 text-sm" data-testid="solution-design-panel">
      <AgentNote items={strList(approach?.['summary'])} />
      {/* The design panel that made it — its members and consolidator — right under the note. */}
      {afterNote}

      <Highlights>
        {/* Same verdict, same colour as the triage card that set it. */}
        <Pill className={depthChip(depth)}>{depth === '' ? 'design' : `${depth} design`}</Pill>
        <Pill className={MUTED} title={componentChangeBreakdown(components)}>
          {components.length} component{components.length === 1 ? '' : 's'}
        </Pill>
        {/* A new area or an amendment sets process policy — rigor,
            sensitivity — for every future change to that folder, so the
            approver must see how many of those this design is asking for. */}
        {mapProposal.length > 0 && (
          <Pill className={WARNING} data-testid="map-changes-highlight">
            <span aria-hidden="true">⚠ </span>
            {mapProposal.length} map change{mapProposal.length === 1 ? '' : 's'}
          </Pill>
        )}
        {/* Unmapped is the reviewer's call, not a violation — muted, not a
            warning. */}
        {unmapped > 0 && <Pill className={MUTED}>{unmapped} unmapped</Pill>}
        {notAddressed.length > 0 && (
          <Pill className={WARNING} data-testid="not-addressed-highlight">
            <span aria-hidden="true">⚠ </span>
            {notAddressed.length} requirement{notAddressed.length === 1 ? '' : 's'} not addressed
          </Pill>
        )}
        {blockingQuestions.length > 0 && (
          <Pill className={WARNING} data-testid="blocking-questions-highlight">
            <span aria-hidden="true">⚠ </span>
            {blockingQuestions.length} blocking question{blockingQuestions.length === 1 ? '' : 's'}
          </Pill>
        )}
        {highRisks.length > 0 && (
          <Pill className={WARNING} data-testid="high-risks-highlight">
            <span aria-hidden="true">⚠ </span>
            {highRisks.length} high risk{highRisks.length === 1 ? '' : 's'}
          </Pill>
        )}
      </Highlights>

      {/* A high-level design leaves the files, the interface and data changes, the analyses and
          the verification to the detailed design (_plans/mvp-rework/07-design-split.md): say where
          they are, rather than show their absence. */}
      {str(payload['altitude']) === 'high' && (
        <p className="text-xs text-muted-foreground" data-testid="detail-pointer">
          High-level design. The files, interface and data changes, analyses and verification are in
          the detailed design.
        </p>
      )}

      {/* Below here, everything is folded: the highlights above carry every warning in it. */}

      {/* The deliverable. Name, what happens to it, which area it lands in
          and which requirements it answers on one line; the responsibility
          and the citations that ground it open on click. */}
      {components.length > 0 && (
        <div data-testid="components">
          <Fold title={`What gets built (${String(components.length)})`}>
            <ComponentList
              components={components}
              mapChangeAreas={mapChangeAreas}
              snapshot={snapshot}
              fileAccess={fileAccess}
            />
          </Fold>
        </div>
      )}

      {/* A requirement that landed on no component is the single most
          important thing on this screen — it means the design misses part of
          what was agreed. It is stated as an absence, in its own banner,
          because a reader scanning components will never notice a gap. */}
      {notAddressed.length > 0 && (
        <Fold
          title={`Requirements not addressed (${String(notAddressed.length)})`}
          hint="Agreed requirements no component answers."
        >
          <ul className="space-y-0.5">
            {notAddressed.map((row, i) => (
              <li
                key={str(row['id'], String(i))}
                className="flex flex-wrap items-baseline gap-x-1.5"
              >
                <RequirementChip id={str(row['id'])} snapshot={snapshot} />
                <span>{str(row['reason'])}</span>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {/* The only open questions that can stop this design moving forward. */}
      {blockingQuestions.length > 0 && (
        <div data-testid="blocking-questions">
          <Fold title={`Blocking open questions (${String(blockingQuestions.length)})`}>
            <ul className="space-y-1.5">
              {blockingQuestions.map((q, i) => (
                <li key={str(q['question'], String(i))} className="flex items-start gap-2">
                  <Pill className={MUTED}>{str(q['owner'], 'design')}</Pill>
                  <span>{str(q['question'])}</span>
                </li>
              ))}
            </ul>
          </Fold>
        </div>
      )}

      {/* The design's obligation list — every `_rogo/` item answered, each reviewer's word
          beside it, disputed first (design-review-convergence 7.8). Open when something is
          disputed or unanswered; folded otherwise. */}
      {/* What the run went through before it delivered: refused submits, the ready check, the
          independent judge's rounds (in-session-doer-validation 11.4). Nothing when it went
          through none. */}
      {/* What a revise changed: each part, the failed entries it fixes, and any part outside
          the failed list (obligation-list-review-and-scoped-revision 3.4). Nothing for any
          other run. */}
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

      {/* Below here, everything is folded — the drill-down, cheapest-to-skip
          items last. The map proposal leads it: approving this design writes
          it into the code map, which outranks any single component, but it is
          a judgment call for the design reviewer rather than something every
          reader must scroll past to find the component list. */}
      {mapProposal.length > 0 && (
        <Fold
          title={`Code map changes (${String(mapProposal.length)})`}
          hint="Proposed, not applied: approving the design writes it into the code map."
        >
          <ul className="space-y-2" data-testid="map-proposal">
            {mapProposal.map((entry, i) => (
              <li key={`${str(entry['kind'])}-${str(entry['functionalArea'], String(i))}`}>
                <MapChangeRow entry={entry} components={components} />
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {(str(approach?.['narrative']) !== '' || diagrams.length > 0) && (
        <Fold title="How it works, in full">
          {str(approach?.['narrative']) !== '' && (
            <p className={cn('whitespace-pre-wrap', AGENT_VOICE)}>{str(approach?.['narrative'])}</p>
          )}
          {diagrams.map((d, i) => (
            <div key={`${str(d['title'], String(i))}-${String(i)}`} className="space-y-1">
              {str(d['title']) !== '' && (
                <div className="text-xs font-medium text-muted-foreground">{str(d['title'])}</div>
              )}
              <MermaidBlock
                block={
                  {
                    kind: 'mermaid',
                    text: str(d['mermaid']),
                    prevText: null,
                    changed: false,
                  } satisfies MermaidRedlineBlock
                }
              />
            </div>
          ))}
        </Fold>
      )}

      {(interfaces.length > 0 || dataModel.length > 0) && (
        <Fold
          title={`Interface and data changes (${String(interfaces.length + dataModel.length)})`}
        >
          <ul className="space-y-1.5">
            {[...interfaces, ...dataModel].map((c, i) => (
              <li key={str(c['name'], String(i))}>
                <span className="font-medium">{str(c['name'])}</span> — {str(c['change'])}
                <Citations
                  items={list(c['citations'])}
                  crId={crId}
                  apiUrl={apiUrl}
                  accessToken={accessToken}
                />
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {(strideRows.length > 0 || failureMatrix.length > 0 || capacityMath.length > 0) && (
        <div data-testid="analyses">
          <Fold
            title={`Analyses (${String(strideRows.length + failureMatrix.length + capacityMath.length)})`}
          >
            <div className="space-y-3">
              {strideRows.length > 0 && (
                <AnalysisTable
                  caption={`STRIDE (${String(strideRows.length)})`}
                  columns={['Element', 'Threat', 'Scenario', 'Resolution']}
                  rows={strideRows.map((r) => [
                    str(r['element']),
                    str(r['threat']),
                    str(r['scenario']),
                    resolutionText(r['resolution']),
                  ])}
                />
              )}
              {failureMatrix.length > 0 && (
                <AnalysisTable
                  caption={`Failure modes (${String(failureMatrix.length)})`}
                  columns={['Dependency', 'Mode', 'Behavior', 'Resolution']}
                  rows={failureMatrix.map((r) => [
                    str(r['dependency']),
                    str(r['mode']),
                    str(r['behavior']),
                    resolutionText(r['resolution']),
                  ])}
                />
              )}
              {capacityMath.length > 0 && (
                <AnalysisTable
                  caption={`Capacity math (${String(capacityMath.length)})`}
                  columns={['Quantity', 'Formula', 'Inputs', 'Result', 'Headroom']}
                  rows={capacityMath.map((r) => [
                    str(r['quantity']),
                    str(r['formula']),
                    inputsText(r),
                    str(r['result']),
                    str(r['headroom'], '—'),
                  ])}
                />
              )}
            </div>
          </Fold>
        </div>
      )}

      {risks.length > 0 && (
        <Fold title={`Risks (${String(risks.length)})`}>
          <ul className="space-y-1.5">
            {risks.map((r, i) => (
              <li key={str(r['id'], String(i))} className="flex items-start gap-2">
                <Pill className={severityChip(str(r['severity']))}>
                  {str(r['severity'], 'low')}
                </Pill>
                <div className="min-w-0">
                  <span>{str(r['risk'])}</span>
                  {r['accepted'] === true && (
                    <span className="text-xs text-muted-foreground"> · accepted</span>
                  )}
                  <div className="text-xs text-muted-foreground">
                    owner {str(r['owner'], 'design')} · trigger: {str(r['trigger'])}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {tried.length > 0 && (
        <Fold title={`What was tried (${String(tried.length)})`}>
          <ExperimentList experiments={tried} />
        </Fold>
      )}

      {alternatives.length > 0 && (
        <Fold
          title={`Alternatives weighed (${String(alternatives.length)})`}
          hint="Including doing nothing — and why each was rejected."
        >
          <ul className="space-y-2">
            {alternatives.map((a, i) => (
              <li key={str(a['id'], String(i))}>
                <RowDetails
                  summary={
                    <span className="inline-flex flex-wrap items-baseline gap-2">
                      <span className="font-medium text-foreground">{str(a['title'])}</span>
                      {a['isDoNothing'] === true && <Pill className={MUTED}>do nothing</Pill>}
                      {strList(a['whyRejected']).length > 0 && (
                        <span className="text-xs text-muted-foreground">
                          Rejected: {strList(a['whyRejected'])[0]}
                          {strList(a['whyRejected']).length > 1 && ' …'}
                        </span>
                      )}
                    </span>
                  }
                >
                  <div className={cn('mt-0.5 space-y-1', AGENT_VOICE)}>
                    <Brief items={strList(a['approach'])} className="text-xs" />
                    {/* The first reason — the summary — is on the row's line; the
                        rest is here. */}
                    <Facts items={strList(a['whyRejected']).slice(1)} muted className="text-xs" />
                    <PlainList label="Pros" items={strList(rec(a['tradeoffs'])?.['pros'])} />
                    <PlainList label="Cons" items={strList(rec(a['tradeoffs'])?.['cons'])} muted />
                  </div>
                </RowDetails>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {decisions.length > 0 && (
        <Fold title={`Decisions recorded (${String(decisions.length)})`}>
          <ul className="space-y-1.5">
            {decisions.map((d, i) => (
              <li key={str(d['id'], String(i))}>
                <div>{str(d['title'], str(d['decision']))}</div>
                {str(d['rationale']) !== '' && (
                  <div className="text-xs text-muted-foreground">{str(d['rationale'])}</div>
                )}
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {derived.length > 0 && (
        <Fold
          title={`Requirements the design created (${String(derived.length)})`}
          hint="Each traces back to the decision that spawned it."
        >
          <ul className="space-y-1">
            {derived.map((d, i) => (
              <li key={str(d['id'], String(i))}>
                <span className="font-medium text-muted-foreground">{str(d['id'])}</span>{' '}
                <Brief items={strList(d['statement'])} />
                <div className="text-xs text-muted-foreground">
                  from {str(d['fromDecisionId'])} — {str(d['rationale'])}
                </div>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {verification.length > 0 && (
        <Fold title={`How it will be verified (${String(verification.length)})`}>
          <ul className="space-y-1">
            {verification.map((v, i) => (
              <li key={`${String(i)}-${str(v['strategy'])}`}>
                <RequirementChip id={reqRef(v['requirementId'])} snapshot={snapshot} />{' '}
                <Pill className={MUTED}>{str(v['method'])}</Pill>{' '}
                <Pill className={MUTED}>{str(v['shape'])}</Pill> {str(v['strategy'])}
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {assumptions !== null && (
        <Fold title="Assumptions">
          {assumptions['none'] === true ? (
            <div className="text-muted-foreground">
              None — <Brief items={strList(assumptions['reason'])} />
            </div>
          ) : (
            <ul className="space-y-1">
              {list(assumptions['items']).map((item, i) => (
                <li key={str(item['assumption'], String(i))}>
                  <span>{str(item['assumption'])}</span>
                  {str(item['insteadOfAsking']) !== '' && (
                    <div className="text-xs text-muted-foreground">
                      Instead of asking: {str(item['insteadOfAsking'])}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Fold>
      )}

      {(goals.length > 0 ||
        nonGoals.length > 0 ||
        mustCoverEcho.length > 0 ||
        nonBlockingQuestions.length > 0) && (
        <Fold
          title={`Goals, coverage and other questions (${String(
            goals.length + nonGoals.length + mustCoverEcho.length + nonBlockingQuestions.length,
          )})`}
        >
          <PlainList label="Goals" items={goals} />
          <PlainList label="Explicitly not goals" items={nonGoals} muted />
          {mustCoverEcho.length > 0 && (
            <Section title={`Requirements covered elsewhere (${String(mustCoverEcho.length)})`}>
              <ul className="space-y-0.5">
                {mustCoverEcho.map((m, i) => (
                  <li key={str(m['item'], String(i))}>
                    <span>{str(m['item'])}</span>{' '}
                    <span className="text-xs text-muted-foreground">— {str(m['where'])}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {nonBlockingQuestions.length > 0 && (
            <Section title={`Non-blocking questions (${String(nonBlockingQuestions.length)})`}>
              <ul className="space-y-1">
                {nonBlockingQuestions.map((q, i) => (
                  <li key={str(q['question'], String(i))} className="flex items-start gap-2">
                    <Pill className={MUTED}>{str(q['owner'], 'design')}</Pill>
                    <span>{str(q['question'])}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </Fold>
      )}
    </div>
  );
}

// A design's map changes: its `mapProposal`, or — a design with the change request's functional
// area list — the list's `new` entries as additions and `amend` entries as amendments, in the row
// shape a proposal has (`functionalArea`, the fields flat on an add, `changes` on an amend).
export function mapChangesOf(payload: Record<string, unknown>): Record<string, unknown>[] {
  const proposal = list(payload['mapProposal']);
  if (proposal.length > 0 || !Array.isArray(payload['functionalAreas'])) return proposal;
  return list(payload['functionalAreas']).flatMap((entry) => {
    const status = str(entry['status']);
    if (status !== 'new' && status !== 'amend') return [];
    return [
      {
        ...entry,
        kind: status === 'new' ? 'add' : 'amend',
        functionalArea: entry['functionalAreaId'],
      },
    ];
  });
}

// One proposed map change, whichever kind it is: a functional area to add
// (its place in the hierarchy, its folder or that it has none, name, purpose,
// features, the floors its folder gets, and the reason the nearest existing
// one is wrong), or an amendment (only the fields that change, and a folder
// it points at). Both cases share one row shape — a mono id, a kind chip,
// and the same expanded detail — because that is how a reviewer reads them:
// "what functional area, what kind of change, why".
function MapChangeRow({
  entry,
  components,
}: {
  readonly entry: Record<string, unknown>;
  readonly components: readonly Record<string, unknown>[];
}) {
  const kind = str(entry['kind']);
  const isAdd = kind === 'add';
  const area = str(entry['functionalArea']);
  // An addition carries its fields flat; an amendment under `changes`.
  const fields = isAdd ? entry : (rec(entry['changes']) ?? {});
  const purpose = str(fields['purpose']);
  const features = strList(fields['features']);
  const parent = str(fields['parent']);
  const rigor = str(fields['rigor']);
  const sensitivity = str(fields['sensitivity']);
  const name = str(fields['name']);
  // Both kinds may name a folder: the new one's own, or one an amendment
  // points at the functional area.
  const dir = str(entry['dir']);
  const otherLabels = labelText(fields);
  const reason = str(entry['reason']);
  const places = components
    .filter((c) => strList(c['areas']).includes(area))
    .map((c) => str(c['name']))
    .filter((n) => n !== '');

  const summary = (
    <span className="inline-flex flex-wrap items-baseline gap-2">
      <code className="font-mono text-xs text-foreground">{area}</code>
      <Pill className={MUTED}>{isAdd ? 'new functional area' : 'amendment'}</Pill>
      {dir !== '' && <code className="font-mono text-xs text-muted-foreground">{dir}</code>}
      {isAdd && dir === '' && <span className="text-xs text-muted-foreground">no folder</span>}
      {name !== '' && <span className="text-muted-foreground">{name}</span>}
    </span>
  );

  return (
    <RowDetails summary={summary}>
      <div className="mt-0.5 space-y-1 pl-4">
        {purpose !== '' && <p>{purpose}</p>}
        {features.length > 0 && (
          <p className="text-xs text-muted-foreground">Features: {features.join('; ')}</p>
        )}
        {/* Where it sits: every addition says, an amendment only when it
            moves the functional area. */}
        {parent !== '' && <p className="text-xs text-muted-foreground">Parent: {parent}</p>}
        {isAdd && parent === '' && <p className="text-xs text-muted-foreground">Top level</p>}
        {isAdd && dir === '' && (
          <p className="text-xs text-muted-foreground">
            No folder of its own
            {parent === '' ? '' : ` — it reads ${parent}'s files`}
          </p>
        )}
        {!isAdd && dir !== '' && (
          <p className="text-xs text-muted-foreground">Points {dir} at it</p>
        )}
        {/* The process floors this proposal sets — warning tone, on purpose:
            each is a policy decision about every future change to the
            folder, and the reviewer should see it as one. */}
        {(rigor !== '' || sensitivity !== '') && (
          <div className="flex flex-wrap gap-1.5">
            {rigor !== '' && <Pill className={WARNING}>rigor {rigor}</Pill>}
            {sensitivity !== '' && <Pill className={WARNING}>sensitivity {sensitivity}</Pill>}
          </div>
        )}
        {otherLabels !== '' && (
          <p className="text-xs text-muted-foreground">Labels: {otherLabels}</p>
        )}
        {reason !== '' && <p className="text-xs text-muted-foreground">Why: {reason}</p>}
        {places.length > 0 && (
          <p className="text-xs text-muted-foreground">Places: {places.join(', ')}</p>
        )}
      </div>
    </RowDetails>
  );
}

// The folder labels besides the two floors, as `maturity legacy · risk high`;
// empty when there are none.
function labelText(fields: Record<string, unknown>): string {
  const parts: string[] = [];
  if (str(fields['maturity']) !== '') parts.push(`maturity ${str(fields['maturity'])}`);
  if (str(fields['risk']) !== '') parts.push(`risk ${str(fields['risk'])}`);
  if (typeof fields['contractSurface'] === 'boolean') {
    parts.push(`contractSurface ${String(fields['contractSurface'])}`);
  }
  if (fields['coversSubfolders'] === false) parts.push('own files only (coversSubfolders: false)');
  return parts.join(' · ');
}

// A resolution is one of exactly three kinds (schema `redCellResolutionSchema`)
// — every STRIDE/failure-mode row is a "red cell" that must name one.
function resolutionText(value: unknown): string {
  const r = rec(value);
  if (r === null) return '';
  const kind = str(r['kind']);
  if (kind === 'mitigation') return `Mitigation — ${str(r['text'])}`;
  if (kind === 'accepted_risk') return `Accepted risk — ${str(r['riskId'])}`;
  if (kind === 'derived_requirement') return `Derived requirement — ${str(r['requirementId'])}`;
  return '';
}

// "jobs/min=5 (src/x.ts:12)" per input — the cited number, not a vibe.
function inputsText(row: Record<string, unknown>): string {
  return list(row['inputs'])
    .map((input) => {
      const source = rec(input['source']);
      const path = source === null ? '' : str(source['path']);
      const line =
        source !== null && typeof source['line'] === 'number' ? `:${String(source['line'])}` : '';
      const cite = path === '' ? '' : ` (${path}${line})`;
      return `${str(input['name'])}=${str(input['value'])}${cite}`;
    })
    .join(', ');
}

// A small generic grid for the three contracted analyses — same shape
// (caption, columns, rows of plain strings) so STRIDE, failure modes and
// capacity math read as one family rather than three bespoke layouts.
function AnalysisTable({
  caption,
  columns,
  rows,
}: {
  readonly caption: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
}) {
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-muted-foreground">{caption}</div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="text-muted-foreground">
            <tr>
              {columns.map((c) => (
                <th key={c} className="pr-2 pb-1 font-medium">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a row carries no id of its own
              <tr key={i} className="border-t">
                {row.map((cell, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a cell has no identity beyond position
                  <td key={j} className="py-1 pr-2 align-top">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// Components grouped by the area(s) they land in, in order of first
// appearance, `unmapped` always last. A component naming more than one area
// appears once per group it belongs to — it is genuinely part of each. A
// design from before the map (no component carries an area) renders flat
// with no pill — grouping under one anonymous heading, or pilling an area
// that does not exist, would say something the payload does not. A design
// placed in exactly one area also stays flat: grouping exists to keep a
// many-area design readable, not to wrap a single heading around everything.
function ComponentList({
  components,
  mapChangeAreas,
  snapshot,
  fileAccess,
}: {
  readonly components: readonly Record<string, unknown>[];
  readonly mapChangeAreas: ReadonlySet<string>;
  readonly snapshot: CrSnapshot | undefined;
  readonly fileAccess: FileAccess | undefined;
}) {
  const placed = components.filter((c) => strList(c['areas']).length > 0);
  if (placed.length === 0) {
    return (
      <ul className="space-y-1.5">
        {components.map((c, i) => (
          <li key={str(c['name'], String(i))}>
            <ComponentRow
              component={c}
              mapChangeAreas={mapChangeAreas}
              snapshot={snapshot}
              fileAccess={fileAccess}
            />
          </li>
        ))}
      </ul>
    );
  }
  const distinctAreas = new Set(placed.flatMap((c) => strList(c['areas'])));
  if (distinctAreas.size <= 1) {
    return (
      <ul className="space-y-1.5">
        {components.map((c, i) => (
          <li key={str(c['name'], String(i))}>
            <ComponentRow
              component={c}
              mapChangeAreas={mapChangeAreas}
              snapshot={snapshot}
              fileAccess={fileAccess}
            />
          </li>
        ))}
      </ul>
    );
  }
  // A component naming several areas lands in every one of their groups —
  // grouping is "where does a reviewer browsing this area find it", not a
  // partition, so the same component can legitimately appear more than once.
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const component of components) {
    const areas = strList(component['areas']);
    for (const area of areas.length > 0 ? areas : ['not placed']) {
      groups.set(area, [...(groups.get(area) ?? []), component]);
    }
  }
  const unmappedGroup = groups.get(UNMAPPED) ?? null;
  groups.delete(UNMAPPED);
  const orderedGroups: [string, Record<string, unknown>[]][] =
    unmappedGroup === null
      ? [...groups.entries()]
      : [...groups.entries(), [UNMAPPED, unmappedGroup]];
  return (
    <div className="space-y-3">
      {orderedGroups.map(([area, members]) => (
        <div key={area} data-testid="area-group" data-area={area}>
          <Section title={area}>
            <ul className="space-y-1.5">
              {members.map((c, i) => (
                <li key={str(c['name'], String(i))}>
                  <ComponentRow
                    component={c}
                    mapChangeAreas={mapChangeAreas}
                    snapshot={snapshot}
                    fileAccess={fileAccess}
                  />
                </li>
              ))}
            </ul>
          </Section>
        </div>
      ))}
    </div>
  );
}

// A declared area is quiet (muted); an area this design's own map proposal
// touches — new or amended — wears the distinct map-change tone with a
// `proposed` suffix so a reviewer never mistakes it for an already-settled
// home; `unmapped` is a warning because it is code with nowhere to live.
function areaPill(
  area: string,
  mapChangeAreas: ReadonlySet<string>,
): { cls: string; label: string } {
  if (area === UNMAPPED) return { cls: WARNING, label: area };
  if (mapChangeAreas.has(area)) return { cls: MAP_CHANGE_TONE, label: `${area} · proposed` };
  return { cls: MUTED, label: area };
}

// One component, readable at a glance. The name, the change, where it lands,
// the requirements it answers and its responsibility's summary (the list's
// first entry) stay on the line; the rest of the responsibility and the
// citations that ground it — the design's evidence, not its claim — open on
// click.
function ComponentRow({
  component,
  mapChangeAreas,
  snapshot,
  fileAccess,
}: {
  readonly component: Record<string, unknown>;
  readonly mapChangeAreas: ReadonlySet<string>;
  readonly snapshot: CrSnapshot | undefined;
  readonly fileAccess: FileAccess | undefined;
}) {
  const [summary, ...responsibility] = strList(component['responsibility']);
  const citations = list(component['citations']);
  const areas = strList(component['areas']);
  const line = (
    <span className="inline-flex flex-wrap items-baseline gap-2">
      <span className="font-medium text-foreground">{str(component['name'])}</span>
      <Pill className={changeChip(str(component['change']))}>
        {str(component['change'], 'modified')}
      </Pill>
      {areas.map((area) => {
        const pill = areaPill(area, mapChangeAreas);
        return (
          <Pill key={area} className={pill.cls} data-testid="area-pill">
            {pill.label}
          </Pill>
        );
      })}
      <RequirementRefs ids={satisfiedBy(component)} snapshot={snapshot} />
      {summary !== undefined && (
        <span className="basis-full text-xs text-muted-foreground" data-testid="component-summary">
          {summary}
        </span>
      )}
    </span>
  );
  if (responsibility.length === 0 && citations.length === 0) return <div>{line}</div>;
  return (
    <RowDetails summary={line}>
      <div className="mt-0.5 pl-4">
        <Facts items={responsibility} />
        <Citations
          items={citations}
          crId={fileAccess?.crId}
          apiUrl={fileAccess?.apiUrl}
          accessToken={fileAccess?.accessToken}
        />
      </div>
    </RowDetails>
  );
}

// `satisfies` entries are requirement refs — a bare id, or `{id}`.
function satisfiedBy(component: Record<string, unknown>): string[] {
  const raw = component['satisfies'];
  if (!Array.isArray(raw)) return [];
  return raw.map((r) => reqRef(r)).filter((r) => r !== '');
}

function reqRef(value: unknown): string {
  if (typeof value === 'string') return value;
  const row = rec(value);
  return row === null ? '' : str(row['id']);
}

function rec(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((v): v is Record<string, unknown> => rec(v) !== null)
    : [];
}
