'use client';

// The thread's row vocabulary (`_plans/agent-session`, Phase B).
//
// The failure this replaces: every row was the same grey card, so "my
// message", "its reply" and "it read a file" all looked alike — and the
// owner's own words never appeared at all. Two shapes, and only two:
//
//   OwnerMessage — tinted bubble, right-indented, "You". Nothing else gets a
//                  bubble, which is what makes a bubble mean "you said this".
//   AgentMessage — flat, full width, role name + live dot.
//
// Everything else is quieter than both: work is one muted receipt line, and
// an owner edit made outside the composer is a centred system row.

import { formatDuration, truncate } from '@rogo/api-schemas/primitives';
import { useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { LocalTime } from '@/shared/components/ui/local-time';
import { Markdown } from '@/shared/components/ui/markdown';
import { AGENT_VOICE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { HELD_ROW_NOTE } from '../conversation/live-state';
import { purposeEventView } from '../conversation/purposeEvents';
import type {
  AgentTextItem,
  DeliverableItem,
  OwnerAnswerItem,
  OwnerTextItem,
  PermissionItem,
  ProposalItem,
  PurposeEventItem,
  QuestionsItem,
  SystemRowItem,
  ToolCallItem,
  ToolStep,
} from './projection';

// Hover-only timestamps: the time matters when you go looking for it and is
// noise the rest of the time.
function Timestamp({ ts }: { readonly ts: string }) {
  if (ts === '') return null;
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return null;
  return (
    <time
      dateTime={ts}
      className="pointer-events-none opacity-0 transition-opacity group-hover:opacity-100"
    >
      <LocalTime iso={ts} style="hm" fallback="" />
    </time>
  );
}

// A message the base conversation holds for an open question batch says so, and why, until the
// batch closes. One that did not reach the api says so too, with a way to send it again.
export function OwnerMessage({
  item,
  failed = null,
  onRetry,
}: {
  readonly item: OwnerTextItem;
  // Why it was not sent; null while it is on its way or delivered.
  readonly failed?: string | null;
  readonly onRetry?: (() => void) | undefined;
}) {
  return (
    <div className="group flex flex-col items-end gap-1" data-testid="owner-message">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Timestamp ts={item.ts} />
        <span>You</span>
      </div>
      <div
        className={cn(
          'max-w-[85%] whitespace-pre-wrap rounded-lg bg-primary/10 px-3 py-2 text-sm',
          // Unconfirmed = the optimistic echo. Muted, not hidden: the message
          // is on its way, and pretending otherwise is what made this feel
          // broken in the first place.
          item.unconfirmed && 'opacity-60',
        )}
        data-unconfirmed={item.unconfirmed ? 'true' : undefined}
      >
        {item.text}
      </div>
      {item.held !== undefined && (
        <p className="text-muted-foreground text-xs" data-testid="owner-held">
          {HELD_ROW_NOTE}
        </p>
      )}
      {failed !== null && (
        <p className="flex items-center gap-2 text-destructive text-xs" data-testid="owner-failed">
          <span>Not sent: {failed}</span>
          {onRetry === undefined ? null : (
            <Button
              type="button"
              variant="link"
              className="h-auto p-0 text-xs"
              onClick={onRetry}
              data-testid="owner-retry"
            >
              Retry
            </Button>
          )}
        </p>
      )}
    </div>
  );
}

// A purpose's own event, drawn by the view its purpose registered; nothing when none did.
export function PurposeEventRow({
  item,
  roleName,
}: {
  readonly item: PurposeEventItem;
  readonly roleName: string;
}) {
  const view = purposeEventView(item.purpose, item.name);
  if (view === undefined) return null;
  return (
    <div data-testid="purpose-event" data-purpose={item.purpose} data-name={item.name}>
      {view.render(item.value, { roleName })}
    </div>
  );
}

// An answer is written back as the owner's turn, quoting what they chose, so
// the log reads Q → A months later.
export function OwnerAnswerMessage({ item }: { readonly item: OwnerAnswerItem }) {
  return (
    <div className="group flex flex-col items-end gap-1" data-testid="owner-answer">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Timestamp ts={item.ts} />
        <span>You</span>
      </div>
      <div className="max-w-[85%] rounded-lg bg-primary/10 px-3 py-2 text-sm">
        {item.lines.map((line) => (
          <div key={line}>{line}</div>
        ))}
      </div>
    </div>
  );
}

export function AgentMessage({
  item,
  roleName,
}: {
  readonly item: AgentTextItem;
  readonly roleName: string;
}) {
  return (
    <div className="group flex flex-col gap-1" data-testid="agent-message">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{roleName}</span>
        <Timestamp ts={item.ts} />
      </div>
      <div className={cn('flex flex-col gap-1', AGENT_VOICE)}>
        <Markdown source={item.text} className="gap-2" />
        {item.streaming && (
          <span className="h-3 w-1.5 animate-pulse bg-muted-foreground" aria-hidden />
        )}
      </div>
    </div>
  );
}

// Centred, muted, GitHub-timeline vocabulary — an owner edit or a note about
// the session, never a message.
export function SystemRow({ item }: { readonly item: SystemRowItem }) {
  return (
    <div
      className={cn(
        'group flex items-center justify-center gap-2 text-center text-xs',
        item.tone === 'neutral' && 'text-muted-foreground',
        item.tone === 'warning' && 'text-warning',
        item.tone === 'error' && 'text-destructive',
      )}
      data-testid="system-row"
    >
      <span>· {item.text}</span>
      <Timestamp ts={item.ts} />
    </div>
  );
}

export function DeliverableMarker({ item }: { readonly item: DeliverableItem }) {
  return (
    <div
      className="flex items-center justify-center gap-2 text-xs text-muted-foreground"
      data-testid="deliverable-marker"
    >
      <span>·</span>
      <span className="font-medium text-foreground">
        {item.deliverableType} v{item.version}
      </span>
      <span>submitted</span>
    </div>
  );
}

// `350ms`, `1.5s`.
function seconds(ms: number): string {
  return formatDuration(ms, { style: 'toolCall' });
}

const STATE_DOT = new Map<ToolStep['state'], string>([
  ['running', 'bg-info motion-safe:animate-pulse'],
  ['ok', 'bg-success'],
  ['error', 'bg-destructive'],
  ['cancelled', 'bg-muted-foreground'],
]);

// ONE tool call, where it happened — the shape a Claude session actually has:
// a name, what it was called with, and what came back. Collapsed to a line;
// click (or Verbose) to see IN and OUT.
export function ToolCall({
  item,
  verbose,
}: {
  readonly item: ToolCallItem;
  readonly verbose: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const open = verbose || expanded;
  const timing = toolTiming(item);

  return (
    <div className="flex flex-col gap-1 text-xs" data-testid="tool-call">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-auto justify-start gap-2 p-0 text-left font-normal hover:bg-transparent"
        aria-expanded={open}
        onClick={() => {
          setExpanded((current) => !current);
        }}
      >
        <span
          aria-hidden
          className={cn(
            'inline-block h-1.5 w-1.5 shrink-0 rounded-full',
            STATE_DOT.get(item.state) ?? 'bg-muted-foreground',
          )}
        />
        <span className="font-medium">{item.toolName}</span>
        <span className="truncate text-muted-foreground">{item.label}</span>
        <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">{timing}</span>
      </Button>

      {open && (
        <div className="flex flex-col gap-1 border-border border-l pl-3">
          {item.input !== undefined && <ToolPane label="IN" body={formatInput(item.input)} />}
          {item.output !== undefined && item.output !== '' && (
            <ToolPane label="OUT" body={item.output} />
          )}
        </div>
      )}
    </div>
  );
}

// A live counter while it runs, its duration once it is done, nothing when
// neither is known.
function toolTiming(item: ToolCallItem): string {
  if (item.state === 'running') {
    return item.elapsedMs === undefined ? '…' : seconds(item.elapsedMs);
  }
  return item.durationMs === undefined ? '' : seconds(item.durationMs);
}

function ToolPane({ label, body }: { readonly label: string; readonly body: string }) {
  return (
    <div className="flex gap-2">
      <span className="shrink-0 text-[10px] text-muted-foreground">{label}</span>
      <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap break-words text-muted-foreground">
        {body}
      </pre>
    </div>
  );
}

// A single string argument reads as itself; anything else as its JSON. Bounded
// because a tool result can be a whole file.
function formatInput(input: Record<string, unknown>): string {
  const entries = Object.entries(input);
  const only = entries.length === 1 ? entries[0] : undefined;
  const text =
    only !== undefined && typeof only[1] === 'string' ? only[1] : JSON.stringify(input, null, 2);
  return truncate(text, 4000);
}

export function QuestionsRow({ item }: { readonly item: QuestionsItem }) {
  return (
    <div className="flex flex-col gap-1 text-sm" data-testid="questions-row">
      <div className="text-muted-foreground text-xs">
        asked you{' '}
        {item.questions.length === 1 ? '1 question' : `${String(item.questions.length)} questions`}
        {item.status !== 'asked' && ` · ${item.status.replaceAll('_', ' ')}`}
      </div>
      <ul className="flex flex-col gap-0.5 border-border border-l pl-3">
        {item.questions.map((question) => (
          <li
            key={question.id}
            className={item.answered.includes(question.id) ? 'text-muted-foreground' : ''}
          >
            {item.answered.includes(question.id) ? '✓' : '·'} {question.question}
          </li>
        ))}
      </ul>
    </div>
  );
}

// Same idea for a permission prompt: what was asked for, and what was decided.
export function PermissionRow({ item }: { readonly item: PermissionItem }) {
  return (
    <div className="flex flex-col gap-1 text-sm" data-testid="permission-row">
      <div className="text-muted-foreground text-xs">
        asked to run {item.toolName}
        {item.decision !== null && ` · ${item.decision}ed`}
        {item.isAutomatic && ' (by policy)'}
      </div>
      <code className="overflow-x-auto border-border border-l pl-3 text-xs">
        {permissionSubject(item.input)}
      </code>
    </div>
  );
}

// The one field that says what a tool would actually DO; the whole input when
// none of them is present.
function permissionSubject(input: Record<string, unknown>): string {
  const fields = new Map(Object.entries(input));
  for (const key of ['command', 'file_path', 'path', 'url', 'pattern']) {
    const value = fields.get(key);
    if (typeof value === 'string' && value !== '') return value;
  }
  return JSON.stringify(input);
}

// A proposal, where no host renders its own card (target chat, 5.2): how many fields it proposed
// and how many are still open. Accepting one is the host's: this row only says it happened.
export function ProposalRow({ item }: { readonly item: ProposalItem }) {
  const fields = Object.keys(item.changes).length;
  const open = fields - item.decisions.length;
  return (
    <div className="flex flex-col gap-1 text-sm" data-testid="proposal-row">
      <div className="text-muted-foreground text-xs">
        proposed {fields === 1 ? '1 field' : `${String(fields)} fields`}
        {item.status === 'decided' ? ' · decided' : open < fields && ` · ${String(open)} open`}
      </div>
      {item.rationale === '' ? null : <p className={AGENT_VOICE}>{item.rationale}</p>}
    </div>
  );
}
