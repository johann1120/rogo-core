'use client';

// Custom React Flow nodes for the CR workflow graph. Pure presentation — each
// receives derived `data` and renders a card with status colour + handles so
// edges connect. Three kinds: a plain activity, a gate cycle (producer ⇄
// validators with a ↺ ×N loop badge), and the phase-group container header.
//
// The elapsed-time clock lives HERE, per node, not in the graph: the graph's
// node/edge memo must stay clock-free, or React Flow gets a new nodes array
// every second while anything runs. Each node subscribes to the clock only
// while its own record is running, so only that one re-renders at 1 Hz.
//
// A panel step's node (in-session-doer-validation 11.2) carries a stacked-
// members badge ("2 + 1") and lists its members — key, family, verdict — and
// the consolidator in its hover card, each member a button to its own run.
// The select callback comes through context, not node data, for the same
// reason as the clock: a callback in the data would rebuild every node on
// every page render.

import { Handle, type NodeProps, Position } from '@xyflow/react';
import { createContext, useContext } from 'react';

import type { PanelMemberSelection } from '@/change-requests/lib/panel';
import { Button } from '@/shared/components/ui/button';
import { Pill } from '@/shared/components/ui/pill';
import { useNowSeconds } from '@/shared/hooks/useNow';
import {
  NODE_STATE,
  PANEL_SHAPE_CHIP,
  reviewVerdictChip,
  reviewVerdictLabel,
} from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { formatDuration } from '../../../shared/lib/formatDuration';

import type { NodeState } from '../WorkflowDiagram/deriveStepStatus';
import { isRunning, type PanelGroup, type PanelGroupRun } from './stepMeta';

/** What a member button in a node's hover card calls: the page's member selection. */
export const PanelMemberSelectContext = createContext<
  ((nodeId: string, member: PanelMemberSelection) => void) | null
>(null);

export interface FlowNodeData {
  title: string;
  subtitle: string;
  state: NodeState;
  // The latest record's stamps; both absent when the step has no record yet.
  startedAt?: string | null | undefined;
  completedAt?: string | null | undefined;
  selected?: boolean | undefined;
  // Latest run's summary line, shown in the hover card.
  summary?: string | undefined;
  // gate_cycle only
  validators?: string[] | undefined;
  maxCycles?: number | undefined;
  producer?: string | undefined;
  // The panels behind the step, latest run each (`panelGroupsFor`); absent
  // for a step no panel ran.
  panels?: readonly PanelGroup[] | undefined;
  [key: string]: unknown;
}

function shell(state: NodeState, selected: boolean | undefined): string {
  // eslint-disable-next-line security/detect-object-injection -- typed NodeState
  const ring = NODE_STATE[state].ring;
  // Amber means now — the selected node's ring is the accent, matching the
  // rail's selected edge and the plan strip's active phase.
  const sel = selected === true ? 'ring-2 ring-accent ring-offset-1' : '';
  return `group relative w-[240px] rounded-lg border-2 bg-card px-3 py-2 text-left shadow-sm transition-all ${ring} ${sel}`;
}

const handleStyle = {
  width: 6,
  height: 6,
  background: 'var(--color-muted-foreground)',
  border: 'none',
};

function useDurationLabel(d: FlowNodeData): string | undefined {
  const nowSec = useNowSeconds(isRunning(d));
  const nowMs = nowSec === null ? null : nowSec * 1000;
  if (d.startedAt === undefined || d.completedAt === undefined) return undefined;
  return formatDuration(d.startedAt, d.completedAt, nowMs) ?? undefined;
}

// One run of a panel in the hover card: its state, who, the family it ran
// on, its verdict.
function PanelRunLine({ label, run }: { readonly label: string; readonly run: PanelGroupRun }) {
  const s = NODE_STATE[run.state];
  return (
    <span className="flex w-full items-center gap-1.5 text-xs">
      <span className={`shrink-0 leading-none ${s.dot}`}>{s.icon}</span>
      <span className="shrink-0 font-mono text-foreground">{label}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {run.family ?? 'family not recorded'}
      </span>
      {run.verdict !== null && (
        <Pill className={cn('shrink-0 px-1.5 py-0', reviewVerdictChip(run.verdict))}>
          {reviewVerdictLabel(run.verdict)}
        </Pill>
      )}
    </span>
  );
}

// A panel's members and its consolidator, in the hover card. A member is a
// button to its own run; `nodrag` keeps React Flow from reading the press as
// the start of a drag, and the click stops here so the node's own click (the
// step) does not follow it.
function PanelList({ group, many }: { readonly group: PanelGroup; readonly many: boolean }) {
  const selectMember = useContext(PanelMemberSelectContext);
  return (
    <div className="mt-1.5 border-t border-border pt-1.5" data-testid="graph-panel-members">
      <div className="mb-0.5 text-xs text-muted-foreground">
        Panel {group.shape}
        {many && ` · ${group.title}`}
      </div>
      <ul className="flex flex-col gap-0.5">
        {group.members.map((m) => (
          <li key={m.nodeId}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="nodrag nopan h-auto w-full justify-start px-1 py-0.5"
              data-testid="graph-panel-member"
              aria-label={`panel member ${m.key} of ${group.title}`}
              onClick={(e) => {
                e.stopPropagation();
                selectMember?.(m.nodeId, m.selection);
              }}
            >
              <PanelRunLine label={m.key} run={m} />
            </Button>
          </li>
        ))}
        <li className="px-1 py-0.5" data-testid="graph-panel-consolidator">
          {group.consolidator === null ? (
            <span className="text-xs text-muted-foreground">
              <span className="font-mono">consolidator</span> {group.pendingNote}
            </span>
          ) : (
            <PanelRunLine label="consolidator" run={group.consolidator} />
          )}
        </li>
      </ul>
    </div>
  );
}

// The stacked-members badge: "2 + 1" per panel behind the node.
function PanelBadges({ panels }: { readonly panels: readonly PanelGroup[] | undefined }) {
  if (panels === undefined || panels.length === 0) return null;
  return (
    <>
      {panels.map((g) => (
        <Pill
          key={g.ownerNodeId}
          className={cn('shrink-0 px-1.5 py-0 text-[10px] tabular-nums', PANEL_SHAPE_CHIP)}
          data-testid="graph-panel-badge"
          title={`${g.title}: ${String(g.members.length)} panel members + consolidator`}
        >
          {g.shape}
        </Pill>
      ))}
    </>
  );
}

// Styled hover card (replaces the native `title` tooltip): status + duration +
// the latest summary, shown on node hover. Positioned to the right so it clears
// the flow; pointer-events-none so it never blocks the click — except on a
// panel step, whose member list is clickable. There the gap to the node is
// padding inside the card's box, so the pointer crossing it stays on the node.
function HoverCard({
  d,
  durationLabel,
}: {
  readonly d: FlowNodeData;
  readonly durationLabel: string | undefined;
}) {
  const s = NODE_STATE[d.state];
  const panels = d.panels ?? [];
  return (
    <div
      className={cn(
        'absolute top-0 left-full z-50 hidden pl-2 group-hover:block',
        panels.length === 0 && 'pointer-events-none',
      )}
    >
      <div className="w-60 rounded-md border border-border bg-popover p-2 text-left shadow-md">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium">{d.title}</span>
          <span className={`shrink-0 text-xs font-medium ${s.dot}`}>● {d.state}</span>
        </div>
        <div className="mt-0.5 text-xs text-muted-foreground">
          {d.subtitle}
          {durationLabel !== undefined && ` · ${durationLabel}`}
          {d.producer !== undefined && ` · of ${d.producer}`}
        </div>
        {d.summary !== undefined && d.summary !== '' ? (
          <p className="mt-1 text-xs text-foreground">{d.summary}</p>
        ) : (
          <p className="mt-1 text-xs text-muted-foreground">No summary yet.</p>
        )}
        {panels.map((g) => (
          <PanelList key={g.ownerNodeId} group={g} many={panels.length > 1} />
        ))}
      </div>
    </div>
  );
}

export function ActivityFlowNode({ data }: NodeProps) {
  const d = data as FlowNodeData;
  const s = NODE_STATE[d.state];
  const durationLabel = useDurationLabel(d);
  return (
    <div className={shell(d.state, d.selected)}>
      <Handle type="target" position={Position.Top} style={handleStyle} />
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium text-foreground">{d.title}</span>
        <span className={`shrink-0 text-base leading-none ${s.dot}`}>{s.icon}</span>
      </div>
      <div className="flex items-center justify-between gap-1 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{d.subtitle}</span>
        <PanelBadges panels={d.panels} />
        {durationLabel !== undefined && <span className="tabular-nums">{durationLabel}</span>}
      </div>
      <HoverCard d={d} durationLabel={durationLabel} />
      <Handle type="source" position={Position.Bottom} style={handleStyle} />
    </div>
  );
}

export function GateFlowNode({ data }: NodeProps) {
  const d = data as FlowNodeData;
  const s = NODE_STATE[d.state];
  const durationLabel = useDurationLabel(d);
  return (
    <div className={shell(d.state, d.selected)}>
      <Handle type="target" position={Position.Top} style={handleStyle} />
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium text-foreground">{d.title}</span>
        <span className={`shrink-0 text-base leading-none ${s.dot}`}>{s.icon}</span>
      </div>
      <div className="mt-0.5 flex items-center gap-1">
        <span className="rounded bg-chart-2/15 px-1.5 py-0.5 text-[10px] font-medium text-chart-2">
          ↺ ×{d.maxCycles ?? 1}
        </span>
        <PanelBadges panels={d.panels} />
        {d.producer !== undefined && (
          <span className="truncate text-[10px] text-muted-foreground">of {d.producer}</span>
        )}
      </div>
      <HoverCard d={d} durationLabel={durationLabel} />
      <Handle type="source" position={Position.Bottom} style={handleStyle} />
    </div>
  );
}
