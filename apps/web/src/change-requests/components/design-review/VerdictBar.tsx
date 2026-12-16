'use client';

// The three verdicts (req §18), and the gates that unlock them (req §§20–21).
//
// Two rules the layout is built around:
//  - Every label names the CONSEQUENCE and the revision. "Approve" alone is a
//    button; "Approve — starts planning against revision 3" is a decision.
//  - A disabled verb says why it is disabled, inline. A gate that only greys
//    out teaches the reviewer nothing except that the page is broken.
//
// `revise` opens the batched-comment confirm (req §23) so the reviewer sees
// exactly what the designer will receive; `approve_with_conditions` opens an
// editor prefilled from the non-accept notes, because the conditions are
// almost always the objections they just wrote.

import type { ReviewComment, ReviewCondition } from '@rogo/api-schemas';
import { useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Facts } from '@/shared/components/ui/facts';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { Select } from '@/shared/components/ui/select';
import type { VerdictGates } from './reviewReducer';

export type VerdictChoice = 'approve' | 'approve_with_conditions' | 'revise';

export interface VerdictExtras {
  readonly conditions?: readonly ReviewCondition[];
  readonly comments?: readonly ReviewComment[];
}

export interface VerdictBarProps {
  readonly revisionId: number;
  readonly gates: VerdictGates;
  readonly prefilledConditions: readonly ReviewCondition[];
  readonly prefilledComments: readonly ReviewComment[];
  readonly busy: boolean;
  readonly posted: boolean;
  readonly error: string | null;
  readonly onSubmit: (choice: VerdictChoice, extras: VerdictExtras) => void;
}

export function VerdictBar({
  revisionId,
  gates,
  prefilledConditions,
  prefilledComments,
  busy,
  posted,
  error,
  onSubmit,
}: VerdictBarProps) {
  const [editor, setEditor] = useState<'conditions' | 'revise' | null>(null);
  const revision = String(revisionId);

  if (posted) {
    return (
      <section
        aria-label="Verdict"
        data-testid="verdict-receipt"
        className="sticky bottom-0 rounded-lg border border-success/30 bg-success/10 p-4 text-sm text-success"
      >
        Verdict submitted against revision {revision}. The workflow has it.
      </section>
    );
  }

  return (
    <section
      aria-label="Verdict"
      data-testid="verdict-bar"
      className="sticky bottom-0 flex flex-col gap-3 rounded-lg border bg-card p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          disabled={busy || !gates.canApprove}
          data-testid="verdict-approve"
          onClick={() => {
            onSubmit('approve', {});
          }}
        >
          Approve — starts planning against revision {revision}
        </Button>
        <Button
          type="button"
          disabled={busy || !gates.canApproveWithConditions}
          data-testid="verdict-conditions"
          onClick={() => {
            setEditor((current) => (current === 'conditions' ? null : 'conditions'));
          }}
        >
          Approve with conditions
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy || !gates.canRevise}
          data-testid="verdict-revise"
          onClick={() => {
            setEditor((current) => (current === 'revise' ? null : 'revise'));
          }}
        >
          Send back for revision
        </Button>
      </div>

      {gates.blockedReasons.length > 0 && (
        <p className="text-xs text-muted-foreground" data-testid="verdict-blocked">
          {gates.blockedReasons.join(' · ')}
        </p>
      )}

      {error !== null && (
        <p className="text-xs text-destructive" data-testid="verdict-error">
          {error}
        </p>
      )}

      {editor === 'conditions' && (
        <ConditionEditor
          revision={revision}
          prefilled={prefilledConditions}
          busy={busy}
          onConfirm={(conditions) => {
            onSubmit('approve_with_conditions', { conditions });
          }}
        />
      )}

      {editor === 'revise' && (
        <ReviseConfirm
          revision={revision}
          comments={prefilledComments}
          busy={busy}
          onConfirm={() => {
            onSubmit('revise', { comments: prefilledComments });
          }}
        />
      )}
    </section>
  );
}

// Conditions are tracked items, not a paragraph: each one names where it gets
// checked, because a condition with no checkpoint is a wish.
function ConditionEditor({
  revision,
  prefilled,
  busy,
  onConfirm,
}: {
  readonly revision: string;
  readonly prefilled: readonly ReviewCondition[];
  readonly busy: boolean;
  readonly onConfirm: (conditions: readonly ReviewCondition[]) => void;
}) {
  const [rows, setRows] = useState<readonly ReviewCondition[]>(prefilled);
  const usable = rows.filter((row) => row.condition.trim() !== '');

  const update = (id: string, patch: Partial<ReviewCondition>): void => {
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const remove = (id: string): void => {
    setRows((current) => current.filter((entry) => entry.id !== id));
  };

  const add = (): void => {
    setRows((current) => [
      ...current,
      { id: nextConditionId(current), condition: '', checkAt: 'final_review' },
    ]);
  };

  return (
    <div className="flex flex-col gap-3" data-testid="condition-editor">
      <p className="text-sm text-muted-foreground">
        These ride with the approval into planning. Approving with conditions starts planning
        against revision {revision}.
      </p>
      {rows.map((row) => (
        <ConditionRow
          key={row.id}
          row={row}
          onChange={(patch) => {
            update(row.id, patch);
          }}
          onRemove={() => {
            remove(row.id);
          }}
        />
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={add}>
          Add condition
        </Button>
        <Button
          type="button"
          disabled={busy || usable.length === 0}
          data-testid="condition-confirm"
          onClick={() => {
            onConfirm(usable);
          }}
        >
          Approve with {usable.length} condition(s)
        </Button>
      </div>
      {usable.length === 0 && (
        <FieldHint tone="error">
          Approved with no conditions is just approved — write at least one, or use Approve.
        </FieldHint>
      )}
    </div>
  );
}

function ConditionRow({
  row,
  onChange,
  onRemove,
}: {
  readonly row: ReviewCondition;
  readonly onChange: (patch: Partial<ReviewCondition>) => void;
  readonly onRemove: () => void;
}) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Field className="min-w-0 flex-1">
        <Label htmlFor={`condition-${row.id}`}>Condition {row.id}</Label>
        <Input
          id={`condition-${row.id}`}
          value={row.condition}
          onChange={(event) => {
            onChange({ condition: event.target.value });
          }}
        />
      </Field>
      <Field>
        <Label htmlFor={`condition-when-${row.id}`}>Checked at</Label>
        <Select
          id={`condition-when-${row.id}`}
          value={row.checkAt}
          onChange={(event) => {
            onChange({ checkAt: event.target.value === 'planning' ? 'planning' : 'final_review' });
          }}
        >
          <option value="planning">planning</option>
          <option value="final_review">final review</option>
        </Select>
      </Field>
      <Button type="button" variant="ghost" className="h-9" onClick={onRemove}>
        Remove
      </Button>
    </div>
  );
}

function nextConditionId(rows: readonly ReviewCondition[]): string {
  return `cond-${String(rows.length + 1)}`;
}

// req §23 — the reviewer sees the exact batch before it is sent. Editing
// happens where the comment was written (the section's note), so this is a
// confirm, not a second editor.
function ReviseConfirm({
  revision,
  comments,
  busy,
  onConfirm,
}: {
  readonly revision: string;
  readonly comments: readonly ReviewComment[];
  readonly busy: boolean;
  readonly onConfirm: () => void;
}) {
  return (
    <div className="flex flex-col gap-3" data-testid="revise-confirm">
      <p className="text-sm text-muted-foreground">
        {comments.length} section-anchored comment(s) go back to the designer against revision{' '}
        {revision}. Edit one by changing its section note above.
      </p>
      <ul className="flex flex-col gap-2">
        {comments.map((comment) => (
          <li key={comment.id} className="rounded-md border p-3 text-sm">
            <p className="text-xs text-muted-foreground">
              {comment.doc} · {comment.sectionId} · {comment.kind}
            </p>
            <Facts items={comment.comment} className="block whitespace-pre-wrap" />
          </li>
        ))}
      </ul>
      <div>
        <Button
          type="button"
          variant="outline"
          disabled={busy || comments.length === 0}
          data-testid="revise-confirm-submit"
          onClick={onConfirm}
        >
          Send {comments.length} comment(s) back
        </Button>
      </div>
    </div>
  );
}
