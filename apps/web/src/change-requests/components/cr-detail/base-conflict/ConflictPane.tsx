'use client';

// One conflict, open (_plans/merge-conflict-with-main.md 4.4, 4.5): the target branch's side on the
// left, this change request's on the right, the lines around them, and Claude's suggestion with
// why. A text conflict is decided by Approve (Claude's fix as it is), Edit then approve (the
// suggestion becomes a text box; approving saves the edit), Use left or Use right; Ask Claude opens
// the assistant beside the pane. A whole-file conflict says what each side did and takes a side.
//
// The suggestion is an assisted field (`data-field` = the conflict's id): a proposal from the
// assistant waits in it with Accept and Dismiss, and Accept only fills the draft — the edit box,
// opened on it. Nothing is decided until the person presses one of the pane's own buttons.

import type { BaseConflictItemView, BaseConflictView } from '@rogo/api-schemas';
import { useId } from 'react';

import { AssistedField } from '@/shared/components/form-assist/AssistedField';
import { Brief } from '@/shared/components/ui/brief';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Label } from '@/shared/components/ui/label';
import { Textarea } from '@/shared/components/ui/textarea';
import { AGENT_VOICE, conflictTextClass } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import {
  APPROVE_EDIT_LABEL,
  APPROVE_LABEL,
  ASK_LABEL,
  CANCEL_EDIT_LABEL,
  choiceWords,
  EDIT_LABEL,
  fileWhyWords,
  outcomeWords,
  PROPOSE_AGAIN_LABEL,
  pendingSuggestionWords,
  RIGHT_SIDE,
  SUGGESTION_HEADING,
  USE_LEFT_LABEL,
  USE_RIGHT_LABEL,
  whereWords,
} from './baseConflictWords';
import { asText } from './conflictAssist';

type Outcome = 'approved' | 'edited' | 'left' | 'right';
type Part = 'left' | 'right' | 'merged' | 'context';

// A text as lines on screen: its last line's ending is not an empty line.
function shown(text: string): string {
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

function Lines({ text, part }: { readonly text: string; readonly part: Part }) {
  if (text === '') return null;
  return <span className={cn('block px-3', conflictTextClass(part))}>{shown(text)}</span>;
}

/** A conflict's text with the lines around it, as code. */
function Code({
  text,
  part,
  before = '',
  after = '',
  testId,
}: {
  readonly text: string | null;
  readonly part: Part;
  readonly before?: string;
  readonly after?: string;
  readonly testId?: string;
}) {
  return (
    <pre
      className="max-h-96 overflow-auto rounded-md border bg-card py-2 font-mono text-xs leading-5"
      data-testid={testId}
    >
      <Lines text={before} part="context" />
      {text === null ? (
        <span className="block px-3 text-muted-foreground">(no such file on this side)</span>
      ) : (
        <span className={cn('block px-3', conflictTextClass(part))}>
          {text === '' ? '(nothing: this side removed these lines)' : shown(text)}
        </span>
      )}
      <Lines text={after} part="context" />
    </pre>
  );
}

export interface ConflictPaneProps {
  readonly item: BaseConflictItemView;
  readonly view: Pick<BaseConflictView, 'targetBranch' | 'proposalState' | 'proposalError'>;
  // What Edit then approve starts from, and what an accepted suggestion leaves.
  readonly draft: string | null;
  readonly editing: boolean;
  // A decision is on its way.
  readonly busy: boolean;
  readonly onDecide: (outcome: Outcome, text?: string) => void;
  readonly onEdit: () => void;
  readonly onDraft: (text: string) => void;
  readonly onCancelEdit: () => void;
  readonly onAsk: () => void;
  readonly onProposeAgain: () => void;
}

function Sides({
  item,
  targetBranch,
}: {
  readonly item: BaseConflictItemView;
  readonly targetBranch: string;
}) {
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <section className="flex min-w-0 flex-col gap-1" aria-label={`Left: ${targetBranch}`}>
        <h3 className="text-xs font-medium text-muted-foreground">Left · {targetBranch}</h3>
        <Code
          text={item.left}
          part="left"
          before={item.contextBefore}
          after={item.contextAfter}
          testId="conflict-left"
        />
      </section>
      <section className="flex min-w-0 flex-col gap-1" aria-label={`Right: ${RIGHT_SIDE}`}>
        <h3 className="text-xs font-medium text-muted-foreground">Right · {RIGHT_SIDE}</h3>
        <Code
          text={item.right}
          part="right"
          before={item.contextBefore}
          after={item.contextAfter}
          testId="conflict-right"
        />
      </section>
    </div>
  );
}

function Suggestion({
  item,
  view,
}: {
  readonly item: BaseConflictItemView;
  readonly view: ConflictPaneProps['view'];
}) {
  const proposal = item.proposal;
  if (proposal === null) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="conflict-suggestion">
        {pendingSuggestionWords(view)}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1.5" data-testid="conflict-suggestion">
      {proposal.choice === 'merged' ? (
        <Code text={proposal.text} part="merged" />
      ) : (
        <p className="text-sm">
          Claude suggests {choiceWords(proposal.choice, view.targetBranch)}.
        </p>
      )}
      <Brief items={proposal.why} className={cn('block text-sm', AGENT_VOICE)} />
    </div>
  );
}

function TextActions(props: ConflictPaneProps & { readonly editorId: string }) {
  const { item, editing, busy, draft } = props;
  if (editing) {
    return (
      <div className="flex flex-col gap-2">
        <Label htmlFor={props.editorId}>The lines to keep</Label>
        <Textarea
          id={props.editorId}
          value={draft ?? ''}
          rows={Math.min(24, Math.max(4, (draft ?? '').split('\n').length + 1))}
          className="font-mono text-xs"
          onChange={(e) => {
            props.onDraft(e.target.value);
          }}
        />
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => {
              props.onDecide('edited', draft ?? '');
            }}
          >
            {APPROVE_EDIT_LABEL}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={props.onCancelEdit}>
            {CANCEL_EDIT_LABEL}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="button"
        size="sm"
        disabled={busy || item.proposal === null}
        onClick={() => {
          props.onDecide('approved');
        }}
      >
        {APPROVE_LABEL}
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={props.onEdit}>
        {EDIT_LABEL}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => {
          props.onDecide('left');
        }}
      >
        {USE_LEFT_LABEL}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => {
          props.onDecide('right');
        }}
      >
        {USE_RIGHT_LABEL}
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={props.onAsk}>
        {ASK_LABEL}
      </Button>
    </div>
  );
}

function SideActions({
  busy,
  onDecide,
}: {
  readonly busy: boolean;
  readonly onDecide: ConflictPaneProps['onDecide'];
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => {
          onDecide('left');
        }}
      >
        {USE_LEFT_LABEL}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => {
          onDecide('right');
        }}
      >
        {USE_RIGHT_LABEL}
      </Button>
    </div>
  );
}

export function ConflictPane(props: ConflictPaneProps) {
  const { item, view } = props;
  const editorId = useId();
  const decision = item.decision;
  return (
    <article
      aria-label={`Conflict ${item.key}`}
      className="flex flex-col gap-4 p-4"
      data-testid="conflict-pane"
    >
      <header className="flex flex-col gap-1">
        <h2 className="break-all font-mono text-sm font-medium">{whereWords(item)}</h2>
        <p
          className={cn('text-xs', decision === null ? 'text-muted-foreground' : 'text-success')}
          data-testid="conflict-decision"
        >
          {decision === null
            ? 'Not decided yet.'
            : `Decided: ${outcomeWords(decision.outcome, view.targetBranch)} (${decision.by}).`}
        </p>
      </header>

      {item.kind === 'file' ? (
        <p className="text-sm">{fileWhyWords(item.why, view.targetBranch)}</p>
      ) : (
        <>
          <Sides item={item} targetBranch={view.targetBranch} />
          {item.base !== null && item.base !== '' && (
            <Disclosure
              summary="What both sides started from"
              summaryClassName="w-fit text-xs text-muted-foreground hover:text-foreground"
            >
              <Code text={item.base} part="context" />
            </Disclosure>
          )}
        </>
      )}

      <section className="flex flex-col gap-2" aria-label={SUGGESTION_HEADING}>
        <h3 className="text-xs font-medium text-muted-foreground">{SUGGESTION_HEADING}</h3>
        {item.kind === 'text' ? (
          <AssistedField
            name={item.key}
            label={`resolution of ${item.key}`}
            renderValue={(value) => <Code text={asText(value)} part="merged" />}
          >
            <Suggestion item={item} view={view} />
          </AssistedField>
        ) : (
          <Suggestion item={item} view={view} />
        )}
        {item.proposal === null && view.proposalState === 'failed' && (
          <span>
            <Button type="button" variant="outline" size="sm" onClick={props.onProposeAgain}>
              {PROPOSE_AGAIN_LABEL}
            </Button>
          </span>
        )}
      </section>

      {item.kind === 'file' ? (
        <SideActions busy={props.busy} onDecide={props.onDecide} />
      ) : (
        <TextActions {...props} editorId={editorId} />
      )}
    </article>
  );
}
