'use client';

// A panel's runs under the step they made (_plans/review-panels.md 5.2): each member — its
// agent, the family it actually ran on, its outcome, how many items it raised and its own step
// folder — then the consolidator, what it dropped and why, and a note when the whole panel
// ran on one family. Shown on a step whose shown record is a consolidator's, or the stand-in of
// a panel whose consolidator has not run (`panelRunFor`).
//
// Below them, the members against the consolidator per obligation (in-session-doer-validation
// 11.6): each member's word beside the consolidator's, side by side once the card is 40rem wide
// and stacked below that; a member's dispute the consolidator confirmed comes first, with the
// disposition entry that gave its reason — or a flag when the record has none.
//
// A doer's panel (the design panel, _plans/mvp-rework/09-design-panel.md "Web") reads otherwise:
// each member's run with a link to every document its record lists — never a fixed file name, a
// detailed designer's is `detailed-design.md` — then what became of each item it raised (kept,
// merged into, dropped and why). A design the consolidator revised alone after a send-back shows
// the panel that made it first, saying so.

import type { PanelDispositionFindingEntry } from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';
import { levelRecordOf } from '@/change-requests/lib/delivery';
import {
  type PanelRun,
  panelIsDoer,
  panelMemberKey,
  ranOnFamily,
  runDocuments,
  runVerdictOf,
} from '@/change-requests/lib/panel';
import type { ActivityRecordRow } from '@/change-requests/lib/snapshotTypes';
import { deriveStepState, type StepState } from '@/change-requests/lib/stepState';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Pill } from '@/shared/components/ui/pill';
import {
  attestationChip,
  panelDispositionChip,
  reviewVerdictChip,
  reviewVerdictLabel,
} from '@/shared/lib/status';
import type { LedgerVerdict } from './obligationLedgerModel';
import {
  attestationStateLabel,
  attestationStateOf,
  type ComparisonRow,
  type Overrule,
  type ProducerComparison,
  panelComparison,
} from './panelComparison';
import { asRecord, contractPayload, FOLD_HEADING, Section, StepStateChip } from './stepPanelKit';

// How a member's items are counted, per contract — the items a consolidator is held to are its
// contract's `reviewAsks` (review-panels 1.3): a design or plan review's comments but its
// suggestions and note_downs (design-levels-adoption 8.1), a code review's findings, a final
// review's issues.
const ITEMS_BY_CONTRACT = new Map<string, (payload: Record<string, unknown>) => number>([
  ['design_review@1', (p) => asksOf(p).length],
  ['detailed_design_review@1', (p) => asksOf(p).length],
  ['plan_review@1', (p) => asksOf(p).length],
  ['code_review@1', (p) => listOf(p['findings']).length],
  ['cr_review@1', (p) => listOf(p['issues']).length],
]);

// A design or plan review's comments that ask something of the doer.
function asksOf(payload: Record<string, unknown>): unknown[] {
  return listOf(payload['comments']).filter(
    (c) => kindOf(c) !== 'suggestion' && kindOf(c) !== 'note_down',
  );
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function kindOf(entry: unknown): unknown {
  return asRecord(entry)?.['kind'];
}

/** How many items a member's delivery raised, or null when its contract is not one counted here. */
export function panelItemCount(record: ActivityRecordRow): number | null {
  const contractId = levelRecordOf(record)?.contractId;
  const count = typeof contractId === 'string' ? ITEMS_BY_CONTRACT.get(contractId) : undefined;
  const payload = contractPayload(record);
  if (count === undefined || payload === null) return null;
  return count(payload);
}

// `<stepId>--<type>~m1/cycle-2` — the member's own folder, as the executor stamped it.
function stepFolderOf(record: ActivityRecordRow): string | null {
  const key = record.inputData?.['stepKey'];
  return typeof key === 'string' && key !== '' ? key : null;
}

// The family the whole panel ran on, when every run names one and they are all the same.
function oneFamily(runs: readonly ActivityRecordRow[]): string | null {
  const families = runs.map((r) => ranOnFamily(r));
  const first = families.at(0) ?? null;
  if (runs.length < 2 || first === null) return null;
  return families.every((f) => f === first) ? first : null;
}

function RunLine({
  label,
  record,
  agentName,
  showItems,
}: {
  readonly label: string;
  readonly record: ActivityRecordRow;
  readonly agentName: string;
  readonly showItems: boolean;
}) {
  const family = ranOnFamily(record);
  // The verdict a run delivered: its contract's own word, else the hoisted decision.
  const verdict = runVerdictOf(record);
  const items = showItems ? panelItemCount(record) : null;
  const folder = showItems ? stepFolderOf(record) : null;
  return (
    <li className="flex flex-col gap-0.5 text-xs" data-testid="panel-run">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-mono text-muted-foreground">{label}</span>
        <span className="font-medium">{agentName}</span>
        <span className="text-muted-foreground">
          {family === null ? 'family not recorded' : `ran on ${family}`}
        </span>
        <StepStateChip state={deriveStepState(record, false)} />
        {verdict !== null && (
          <Pill className={reviewVerdictChip(verdict)}>{reviewVerdictLabel(verdict)}</Pill>
        )}
        {items !== null && (
          <span className="text-muted-foreground">
            {items} {items === 1 ? 'item' : 'items'}
          </span>
        )}
      </div>
      {folder !== null && <span className="font-mono text-muted-foreground">{folder}</span>}
    </li>
  );
}

function DispositionCounts({
  entries,
}: {
  readonly entries: readonly PanelDispositionFindingEntry[];
}) {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.outcome, (counts.get(entry.outcome) ?? 0) + 1);
  if (counts.size === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {[...counts].map(([outcome, n]) => (
        <Pill key={outcome} className={panelDispositionChip(outcome)}>
          {n} {outcome}
        </Pill>
      ))}
    </div>
  );
}

function Drops({ entries }: { readonly entries: readonly PanelDispositionFindingEntry[] }) {
  const dropped = entries.filter((e) => e.outcome === 'dropped');
  if (dropped.length === 0) return null;
  return (
    <ul className="space-y-1 text-xs" data-testid="panel-drops">
      {dropped.map((entry) => (
        <li key={`${entry.member}:${entry.itemId ?? ''}`} className="flex flex-wrap gap-x-2">
          <Pill className={panelDispositionChip(entry.outcome)}>
            {entry.itemId === undefined ? 'rejection overturned' : 'dropped'}
          </Pill>
          <span className="font-mono text-muted-foreground">
            {entry.itemId === undefined ? entry.member : `${entry.member} · ${entry.itemId}`}
          </span>
          <span>{entry.reason ?? 'no reason recorded'}</span>
        </li>
      ))}
    </ul>
  );
}

// One run's word on one obligation: its label, the chip, its reason.
function WordLine({
  label,
  verdict,
  none,
}: {
  readonly label: string;
  readonly verdict: LedgerVerdict | null;
  // What stands in when the run wrote no word on it.
  readonly none: string;
}) {
  const state = verdict === null ? null : attestationStateOf(verdict);
  return (
    <div
      className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5"
      data-testid="panel-comparison-word"
      data-run={label}
      data-state={state ?? 'none'}
    >
      <span className="font-mono text-muted-foreground">{label}</span>
      {state === null ? (
        <span className="text-muted-foreground">{none}</span>
      ) : (
        <Pill className={attestationChip(state)}>{attestationStateLabel(state)}</Pill>
      )}
      {verdict?.reason !== undefined && verdict.reason.trim() !== '' && (
        <span className="text-foreground">{verdict.reason}</span>
      )}
    </div>
  );
}

// The disposition entry behind one overruled member dispute, or the flag that there is none.
function OverruleLine({ overrule }: { readonly overrule: Overrule }) {
  const { member, entry } = overrule;
  const reason = entry?.reason?.trim() ?? '';
  return (
    <div
      className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5"
      data-testid="panel-overrule"
      data-member={member}
      data-entry={entry === null ? 'missing' : 'present'}
    >
      <span className="text-muted-foreground">
        overruled <span className="font-mono">{member}</span>&apos;s dispute
      </span>
      {entry === null && (
        <>
          <Pill className={attestationChip('confirmed_no_reason')}>no entry</Pill>
          <span className="text-muted-foreground">
            the record carries no disposition entry for it, so no reason
          </span>
        </>
      )}
      {entry !== null && reason === '' && (
        <Pill className={attestationChip('confirmed_no_reason')}>no reason</Pill>
      )}
      {reason !== '' && <span className="text-foreground">{reason}</span>}
    </div>
  );
}

// One obligation: the members' words in one column, the consolidator's (and the disposition of
// any member dispute it overruled) in the other.
function ComparisonRowView({
  row,
  consolidatorRan,
}: {
  readonly row: ComparisonRow;
  readonly consolidatorRan: boolean;
}) {
  const overruled = row.overrules.length > 0;
  return (
    <li
      className="space-y-1 rounded border p-2"
      data-testid="panel-comparison-row"
      data-obligation-id={row.id}
      data-overruled={overruled ? 'true' : 'false'}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-mono text-foreground">{row.id}</span>
        {overruled && (
          <Pill className={panelDispositionChip('dropped')}>member dispute overruled</Pill>
        )}
      </div>
      <div className="grid grid-cols-1 gap-2 @min-[40rem]:grid-cols-2">
        <div className="space-y-1" data-testid="panel-comparison-members">
          <div className="text-muted-foreground @min-[40rem]:hidden">Members</div>
          {row.members.map((member) => (
            <WordLine key={member.key} label={member.key} verdict={member.verdict} none="no row" />
          ))}
        </div>
        <div className="space-y-1" data-testid="panel-comparison-consolidator">
          <div className="text-muted-foreground @min-[40rem]:hidden">Consolidator</div>
          <WordLine
            label="consolidator"
            verdict={row.consolidator}
            none={consolidatorRan ? 'no row' : 'has not run'}
          />
          {row.overrules.map((overrule) => (
            <OverruleLine key={overrule.member} overrule={overrule} />
          ))}
        </div>
      </div>
    </li>
  );
}

// One producer's list: the rows any run disputed open, the rest folded.
function ProducerComparisonView({
  comparison,
  consolidatorRan,
}: {
  readonly comparison: ProducerComparison;
  readonly consolidatorRan: boolean;
}) {
  const { producer, rows } = comparison;
  const atIssue = rows.filter((r) => r.disputed);
  const agreed = rows.filter((r) => !r.disputed);
  const overrules = rows.flatMap((r) => r.overrules);
  const missing = overrules.filter((o) => o.entry === null).length;
  const heading = [
    `On ${producer}'s list`,
    countOf(rows.length, 'obligation', 'obligations'),
    overrules.length > 0 &&
      `${countOf(overrules.length, 'member dispute', 'member disputes')} overruled`,
    missing > 0 && `${String(missing)} with no entry`,
  ]
    .filter((part): part is string => part !== false)
    .join(' · ');
  const list = (shown: readonly ComparisonRow[]) => (
    <ul className="space-y-1.5">
      {shown.map((row) => (
        <ComparisonRowView key={row.id} row={row} consolidatorRan={consolidatorRan} />
      ))}
    </ul>
  );
  return (
    <div className="space-y-1.5" data-testid="panel-comparison" data-producer={producer}>
      <div className="text-muted-foreground">{heading}</div>
      <div className="hidden gap-2 text-muted-foreground @min-[40rem]:grid @min-[40rem]:grid-cols-2">
        <span>Members</span>
        <span>Consolidator</span>
      </div>
      {atIssue.length > 0 && list(atIssue)}
      {agreed.length > 0 && (
        <Disclosure
          className="rounded border"
          summaryClassName={`px-2 py-1.5 ${FOLD_HEADING}`}
          summary={`No run disputed (${String(agreed.length)})`}
          data-testid="panel-comparison-agreed"
        >
          <div className="border-t p-2">{list(agreed)}</div>
        </Disclosure>
      )}
    </div>
  );
}

function PanelComparisons({ run }: { readonly run: PanelRun }) {
  const comparisons = panelComparison(run);
  if (comparisons.length === 0) return null;
  return (
    <Section
      title="Members and consolidator, per obligation"
      hint="Each member's word on the doer's obligations beside the consolidator's. A member's dispute the consolidator confirmed comes first, with the reason its disposition gave."
    >
      <div className="@container space-y-3 text-xs">
        {comparisons.map((comparison) => (
          <ProducerComparisonView
            key={comparison.producer}
            comparison={comparison}
            consolidatorRan={run.consolidator !== null}
          />
        ))}
      </div>
    </Section>
  );
}

// A member in one of these did not deliver, so the consolidator never ran.
const NOT_DELIVERED: ReadonlySet<StepState['kind']> = new Set([
  'failed',
  'blocked',
  'delivered-invalid',
  'ended',
]);

export function PanelSection({
  run,
  agentNameOf,
  revisedBy = null,
  onOpenDocument,
}: {
  readonly run: PanelRun;
  // The agent a run ran as; the caller knows the names.
  readonly agentNameOf: (record: ActivityRecordRow) => string;
  // The shown record, when it revised the panel's output alone (`panelViewFor`).
  readonly revisedBy?: ActivityRecordRow | null;
  // Opens one document a run wrote, by its repository path; without it the path is shown.
  readonly onOpenDocument?: (path: string, recordId: string) => void;
}) {
  if (panelIsDoer(run)) {
    return (
      <DoerPanelSection
        run={run}
        agentNameOf={agentNameOf}
        revisedBy={revisedBy}
        onOpenDocument={onOpenDocument}
      />
    );
  }
  const { consolidator, members, disposition } = run;
  const runs = consolidator === null ? members : [...members, consolidator];
  const family = oneFamily(runs);
  const memberFailed = members.some((m) => NOT_DELIVERED.has(deriveStepState(m, false).kind));
  return (
    <div className="space-y-3" data-testid="panel-section">
      <Section
        title="Panel"
        hint={`${String(members.length)} members each do this step; the consolidator merges their outputs into the step's one output.`}
      >
        <ul className="space-y-2">
          {members.map((member) => (
            <RunLine
              key={member.id}
              label={panelMemberKey(member) ?? 'member'}
              record={member}
              agentName={agentNameOf(member)}
              showItems
            />
          ))}
          {consolidator === null ? (
            <li className="text-xs text-muted-foreground" data-testid="panel-no-consolidator">
              {memberFailed
                ? 'The consolidator did not run: a member did not deliver.'
                : 'The consolidator runs once every member has delivered.'}
            </li>
          ) : (
            <RunLine
              label="consolidator"
              record={consolidator}
              agentName={agentNameOf(consolidator)}
              showItems={false}
            />
          )}
        </ul>
        <DispositionCounts entries={disposition} />
        <Drops entries={disposition} />
        {family !== null && (
          <Banner tone="warning" className="px-2 py-1 text-xs" data-testid="panel-one-family">
            Every {consolidator === null ? 'member' : 'member and the consolidator'} ran on {family}
            : this panel gave one family's view, not several.
          </Banner>
        )}
      </Section>
      <PanelComparisons run={run} />
    </div>
  );
}

// ── A doer's panel (_plans/mvp-rework/09-design-panel.md, "Web") ────────────

// A document's name below its run's own step folder, or its path when it lies elsewhere.
function documentName(record: ActivityRecordRow, path: string): string {
  const folder = stepFolderOf(record);
  const at = folder === null ? -1 : path.indexOf(`/${folder}/`);
  return folder === null || at === -1 ? path : path.slice(at + folder.length + 2);
}

function DocumentLinks({
  record,
  onOpenDocument,
}: {
  readonly record: ActivityRecordRow;
  readonly onOpenDocument: ((path: string, recordId: string) => void) | undefined;
}) {
  const docs = runDocuments(record);
  if (docs.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-0.5" data-testid="panel-member-documents">
      {docs.map((path) => (
        <li key={path}>
          {onOpenDocument === undefined ? (
            <span className="font-mono text-muted-foreground">{path}</span>
          ) : (
            <Button
              variant="link"
              className="h-auto p-0 font-mono text-xs"
              title={path}
              data-testid="panel-member-document"
              onClick={() => {
                onOpenDocument(path, record.id);
              }}
            >
              {documentName(record, path)}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

// One member item's fate: kept / merged into one of the consolidator's items / dropped, and why.
function ItemFate({ entry }: { readonly entry: PanelDispositionFindingEntry }) {
  const reason = entry.reason?.trim() ?? '';
  return (
    <li
      className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
      data-testid="panel-item-fate"
      data-member={entry.member}
      data-item={entry.itemId ?? ''}
      data-outcome={entry.outcome}
    >
      <span className="font-mono text-foreground">{entry.itemId ?? 'the whole output'}</span>
      <Pill className={panelDispositionChip(entry.outcome)}>{entry.outcome}</Pill>
      {entry.into !== undefined && entry.outcome !== 'dropped' && (
        <span className="text-muted-foreground">
          into <span className="font-mono text-foreground">{entry.into}</span>
        </span>
      )}
      {reason !== '' && <span className="text-foreground">{reason}</span>}
      {reason === '' && entry.outcome === 'dropped' && (
        <span className="text-muted-foreground">no reason recorded</span>
      )}
    </li>
  );
}

function DoerMember({
  member,
  agentName,
  entries,
  consolidatorRan,
  onOpenDocument,
}: {
  readonly member: ActivityRecordRow;
  readonly agentName: string;
  readonly entries: readonly PanelDispositionFindingEntry[];
  readonly consolidatorRan: boolean;
  readonly onOpenDocument: ((path: string, recordId: string) => void) | undefined;
}) {
  const key = panelMemberKey(member) ?? 'member';
  const family = ranOnFamily(member);
  return (
    <li className="space-y-1 rounded border p-2 text-xs" data-testid="panel-run" data-member={key}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-mono text-muted-foreground">{key}</span>
        <span className="font-medium">{agentName}</span>
        <span className="text-muted-foreground">
          {family === null ? 'family not recorded' : `ran on ${family}`}
        </span>
        <StepStateChip state={deriveStepState(member, false)} />
      </div>
      <DocumentLinks record={member} onOpenDocument={onOpenDocument} />
      {entries.length > 0 ? (
        <ul className="space-y-0.5" data-testid="panel-item-fates">
          {entries.map((entry) => (
            <ItemFate key={`${entry.member}:${entry.itemId ?? ''}`} entry={entry} />
          ))}
        </ul>
      ) : (
        consolidatorRan && (
          <p className="text-muted-foreground">The consolidator recorded nothing of its items.</p>
        )
      )}
    </li>
  );
}

function DoerPanelSection({
  run,
  agentNameOf,
  revisedBy,
  onOpenDocument,
}: {
  readonly run: PanelRun;
  readonly agentNameOf: (record: ActivityRecordRow) => string;
  readonly revisedBy: ActivityRecordRow | null;
  readonly onOpenDocument: ((path: string, recordId: string) => void) | undefined;
}) {
  const { consolidator, members, disposition } = run;
  const runs = consolidator === null ? members : [...members, consolidator];
  const family = oneFamily(runs);
  const memberFailed = members.some((m) => NOT_DELIVERED.has(deriveStepState(m, false).kind));
  return (
    <div className="space-y-3" data-testid="panel-section" data-panel="doer">
      <Section
        title="Panel"
        hint={`${String(members.length)} members each did this step on their own; the consolidator merged their work into the step's one output, accounting for every item each raised.`}
      >
        {revisedBy !== null && (
          <p className="text-xs text-muted-foreground" data-testid="panel-revised">
            The consolidator revised this output alone after a send-back; below is the panel that
            made it first.
          </p>
        )}
        <ul className="space-y-2">
          {members.map((member) => (
            <DoerMember
              key={member.id}
              member={member}
              agentName={agentNameOf(member)}
              entries={disposition.filter((e) => e.member === panelMemberKey(member))}
              consolidatorRan={consolidator !== null}
              onOpenDocument={onOpenDocument}
            />
          ))}
          {consolidator === null ? (
            <li className="text-xs text-muted-foreground" data-testid="panel-no-consolidator">
              {memberFailed
                ? 'The consolidator did not run: a member did not deliver.'
                : 'The consolidator runs once every member has delivered.'}
            </li>
          ) : (
            <li className="space-y-1 text-xs" data-testid="panel-consolidator">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-mono text-muted-foreground">consolidator</span>
                <span className="font-medium">{agentNameOf(consolidator)}</span>
                <span className="text-muted-foreground">
                  {ranOnFamily(consolidator) === null
                    ? 'family not recorded'
                    : `ran on ${String(ranOnFamily(consolidator))}`}
                </span>
                <StepStateChip state={deriveStepState(consolidator, false)} />
              </div>
              <DocumentLinks record={consolidator} onOpenDocument={onOpenDocument} />
            </li>
          )}
        </ul>
        <DispositionCounts entries={disposition} />
        {family !== null && (
          <Banner tone="warning" className="px-2 py-1 text-xs" data-testid="panel-one-family">
            Every {consolidator === null ? 'member' : 'member and the consolidator'} ran on {family}
            : this panel gave one family's view, not several.
          </Banner>
        )}
      </Section>
    </div>
  );
}
