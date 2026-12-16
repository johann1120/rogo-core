import type { Agent, ScopeLevel } from '@rogo/api-schemas';

import { RunLine } from '@/shared/components/admin/RunLine';
import { SourceBadge } from '@/shared/components/admin/SourceBadge';
import { Button } from '@/shared/components/ui/button';
import { LocalTime } from '@/shared/components/ui/local-time';
import { Pill } from '@/shared/components/ui/pill';

import type { ActivityRow, PanelView } from './rows';
import { levelReason, stageLabel } from './rows';
import { StepEditor } from './StepEditor';

// Total column count of the table, and the ONE place the order is written
// down: activity, type, stage, harness, session, model, effort, assurance
// level, source, change. `ExecutionSpine`'s COLUMNS must match it exactly —
// they drifted once and the Session header sat over the harness.
export const SPINE_COLUMN_COUNT = 10;

// A CR-level step (intake/design/planning/close — never `implementation`,
// which runs once per phase and stays editable regardless of what already
// ran) that has a completed record on THIS CR. Locked: no Change button,
// "completed <time>" in place of the source badge (Phase 5).
// `harness`/`model`/`effort` come from `inputData.execution` once Phase 6
// records it — null until then, in which case the agent's own name is all the
// line can honestly say.
export interface LockedRun {
  agentName: string;
  completedAt: string | null;
  harness: string | null;
  model: string | null;
  effort: string | null;
}

export function StepRow({
  item,
  agents,
  scope,
  scopeId,
  isOpen,
  onToggle,
  locked,
}: {
  readonly item: ActivityRow;
  readonly agents: readonly Agent[];
  readonly scope: ScopeLevel;
  readonly scopeId: string | null;
  readonly isOpen: boolean;
  readonly onToggle: () => void;
  readonly locked?: LockedRun | undefined;
}) {
  return (
    <>
      {/* One activity is one block. A level-keyed line belongs to the activity
          above it, so it carries no top border and repeats none of that
          activity's own cells — it is the exception to the row, drawn as part
          of it, never a second activity with the same name. */}
      <tr className={item.isVariant ? 'align-baseline' : 'border-t border-border align-baseline'}>
        {item.isVariant ? (
          <ContinuationCells activityType={item.activityType} />
        ) : (
          <>
            <td className="py-2 pr-4 font-medium">{item.displayName}</td>
            <td className="py-2 pr-4 font-mono text-xs text-muted-foreground">
              {item.activityType}
            </td>
            <td className="py-2 pr-4 text-muted-foreground">{stageLabel(item.stage)}</td>
          </>
        )}
        {locked ? <LockedRunCells locked={locked} /> : <RunCells item={item} />}
        <td className="py-2 pr-4">
          <AssuranceCell item={item} />
        </td>
        <td className="py-2 pr-4">
          {locked ? (
            <RanAt completedAt={locked.completedAt} />
          ) : (
            item.effective && <SourceBadge from={item.effective.from} scope={scope} />
          )}
        </td>
        <td className="py-2 text-right">
          {!locked && (
            <Button type="button" variant="ghost" size="sm" onClick={onToggle}>
              {isOpen ? 'Cancel' : 'Change'}
            </Button>
          )}
        </td>
      </tr>
      {item.panel !== null && !locked && (
        <PanelLine activityType={item.activityType} panel={item.panel} />
      )}
      {isOpen && !locked && (
        <tr>
          <td colSpan={SPINE_COLUMN_COUNT} className="pb-3">
            <StepEditor
              activityType={item.activityType}
              panelCapable={item.panelCapable}
              scope={scope}
              scopeId={scopeId}
              agents={agents}
              effective={item.effective}
              level={item.level}
              onClose={onToggle}
            />
          </td>
        </tr>
      )}
    </>
  );
}

// The activity's own cells, left blank on a continuation line and bridged by
// a rail so the two lines read as one block. Screen readers still hear which
// activity the line is about — the repeat is dropped from the screen, never
// from the accessible name.
function ContinuationCells({ activityType }: { readonly activityType: string }) {
  return (
    <>
      <td className="pb-2 pl-2 pr-4">
        <span className="sr-only">{activityType}, continued</span>
        <span aria-hidden="true" className="block h-3 w-px bg-border" />
      </td>
      <td className="pb-2 pr-4" />
      <td className="pb-2 pr-4" />
    </>
  );
}

// A panel line's members and consolidator, directly under the run cells that
// describe its consolidator (_plans/review-panels.md, 6.1). Its own line, no
// top border, so it reads as part of the line above: the names are too long
// to share a cell with a model or an effort.
// The panel under the run cells: each member as a chip (model · effort, the
// agent's full name on hover), then who consolidates.
function PanelLine({
  activityType,
  panel,
}: {
  readonly activityType: string;
  readonly panel: PanelView;
}) {
  return (
    <tr className="align-baseline">
      <td colSpan={3} className="pb-2 pr-4">
        <span className="sr-only">{activityType}, panel</span>
      </td>
      <td colSpan={SPINE_COLUMN_COUNT - 3} className="pb-2 pr-4">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>Panel</span>
          {panel.members.map((seat, index) => (
            <Pill
              // biome-ignore lint/suspicious/noArrayIndexKey: seats are positional; one agent may hold two
              key={index}
              title={seat.name}
              className="border bg-card font-normal text-foreground"
            >
              {seat.label}
            </Pill>
          ))}
          <span>consolidated by</span>
          <Pill
            title={panel.consolidator.name}
            className="border bg-card font-normal text-foreground"
          >
            {panel.consolidator.label}
          </Pill>
        </div>
      </td>
    </tr>
  );
}

const INERT_MESSAGE = 'No agent assigned — this activity cannot run. Assign one.';

// Harness, session kind, model, effort — exactly four cells, or the inert
// message spanning all four when nobody runs the step. An assignment that
// explicitly skips reads the same way: its source badge still says where the
// skip was set, which is what "Clear this override" needs.
function RunCells({ item }: { readonly item: ActivityRow }) {
  if (item.effective?.agentId) return <RunLine agent={item.agent} />;
  return (
    <td colSpan={4} className="py-2 pr-4 text-muted-foreground">
      {INERT_MESSAGE}
    </td>
  );
}

// What a completed run actually ran on, in the same four columns. Nothing was
// recorded about HOW it ran on pre-Phase-6 records, so the agent's computed
// name — which spells out the same four fields — is the honest single value,
// spanning the cells it stands for.
function LockedRunCells({ locked }: { readonly locked: LockedRun }) {
  if (locked.harness === null) {
    return (
      <td colSpan={4} className="py-2 pr-4 tabular-nums text-muted-foreground">
        {locked.agentName}
      </td>
    );
  }
  return (
    <>
      <td className="py-2 pr-4 tabular-nums text-muted-foreground">{locked.harness}</td>
      <td className="py-2 pr-4 tabular-nums text-muted-foreground" />
      <td className="py-2 pr-4 tabular-nums">{locked.model}</td>
      <td className="py-2 pr-4 tabular-nums text-muted-foreground">{locked.effort}</td>
    </>
  );
}

// When it ran, in place of the source badge. The formatted time is the
// viewer's local clock — inherently different from whatever timezone rendered
// the initial server HTML, so React's hydration diff here is expected, not a
// real mismatch.
function RanAt({ completedAt }: { readonly completedAt: string | null }) {
  return (
    <span className="text-muted-foreground" suppressHydrationWarning>
      {completedAt ? (
        <>
          completed <LocalTime iso={completedAt} style="datetime" fallback="" />
        </>
      ) : (
        'ran'
      )}
    </span>
  );
}

// `every level` is the ordinary case and stays quiet. A keyed level is the
// exception the operator came to see, so it gets the page's only accent AND
// the reason it applies — a chip reading `L3` on its own is a fact with the
// question still attached, which is exactly the gap that sent an operator
// looking: the page said dsh, the request opened a Claude session.
function AssuranceCell({ item }: { readonly item: ActivityRow }) {
  if (item.level === null) {
    return <span className="text-xs text-muted-foreground">{item.levelLabel}</span>;
  }
  return (
    <span className="flex flex-col gap-0.5">
      <Pill className="w-fit bg-accent/15 text-accent">{item.levelLabel}</Pill>
      <span className="text-xs text-muted-foreground">{levelReason(item.level)}</span>
    </span>
  );
}
