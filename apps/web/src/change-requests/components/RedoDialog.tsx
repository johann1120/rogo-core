'use client';

// Redo a finished step (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a "Screens"; the
// prototype's screen 3): the step, what it replaces (`RedoPreview`, each section folded but for
// its counts), instructions for its first cycle, whether to update from main first — with the
// answer whether main merges cleanly — and Redo. Opened from Redo on the control bar and on a
// step's card, from a Dispatcher's suggestion (`?act=redo`) and from the inputs check, filled in
// from what each knows. A redo from the first step starts over on the latest target branch
// (_plans/conversation-windows-and-detail-level.md 6.4): the dialog says so, and offers no update
// from main — there is nothing to merge.
//
// The redo is sent with the token of the preview the person saw, and the run it named
// (`expectedRunId`). When something moved since (a record, a ticket, the head or main), the api
// refuses it `PREVIEW_CHANGED` with the preview as it is now; the dialog shows that one and says
// so, and the next Redo sends its token. Another run in the shown one's place is refused STALE,
// said as the error.

import type { RedoPreviewView as RedoPreviewData } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useId, useState } from 'react';
import {
  fetchRedoPreview,
  RedoPreviewChangedError,
  requestRedo,
} from '@/change-requests/lib/crControlClient';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { Dialog } from '@/shared/components/ui/dialog';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import { Select } from '@/shared/components/ui/select';
import { Textarea } from '@/shared/components/ui/textarea';
import type { BrowserApi } from '@/shared/lib/browserApi';

import { aheadWords, RedoPreview } from './RedoPreview';

/** A step the change request can be redone from, as the api's redo names it. */
export interface RedoTargetOption {
  readonly key: string;
  // An activity type, a gate's reviewer (the api lands on the gate), or `implementation`.
  readonly activityType: string;
  // The phase, for one of its own steps; null otherwise.
  readonly phaseId: string | null;
  // The step the redo signals: the CR step's index, or the phase step's with `phaseId`.
  readonly stepIndex: number;
  readonly label: string;
  // The activity types a selected step is redone as this target for.
  readonly covers: readonly string[];
  // Why a redo from it is refused now (the api's sentence); null or absent: it can be redone.
  readonly refusal?: { readonly code: string; readonly says: string } | null;
  // The definition's first step: a redo from it starts over on the latest target branch, so
  // there is no update from main to choose (_plans/conversation-windows-and-detail-level.md 6.4).
  readonly startsOver?: boolean;
}

/** What the dialog opens with. */
export interface RedoDialogFill {
  readonly targetKey: string;
  readonly instructions: string;
  readonly updateBase: boolean;
  // Where it was filled in from, said under the title ("the Dispatcher’s judgement of 10:31").
  readonly filledFrom: string | null;
}

export interface RedoDone {
  readonly requestNumber: number;
  readonly label: string;
}

type PreviewState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly preview: RedoPreviewData; readonly changed: boolean };

// A preview read for one step, on one attempt: a read for another is not shown.
interface PreviewRead {
  readonly key: string;
  readonly attempt: number;
  readonly state: PreviewState;
}

/** A step's label mid-sentence: "the implementation"; a step's own name as it is. */
export function midSentence(label: string): string {
  return label.startsWith('The ') ? `the ${label.slice(4)}` : label;
}

export function RedoDialog({
  api,
  changeRequest,
  targets,
  fill,
  nextRequestNumber,
  onClose,
  onRedone,
}: {
  readonly api: BrowserApi;
  readonly changeRequest: {
    readonly id: string;
    readonly crNumber: number;
    readonly title: string;
    readonly targetBranch: string;
  };
  readonly targets: readonly RedoTargetOption[];
  readonly fill: RedoDialogFill;
  // The number the redo request will get: the old head is kept under it.
  readonly nextRequestNumber: number | null;
  readonly onClose: () => void;
  readonly onRedone: (done: RedoDone) => void;
}) {
  const ids = useId();
  const stepId = `${ids}-step`;
  const instructionsId = `${ids}-instructions`;
  const replacesId = `${ids}-replaces`;
  const [targetKey, setTargetKey] = useState(fill.targetKey);
  const [instructions, setInstructions] = useState(fill.instructions);
  const [updateBase, setUpdateBase] = useState(fill.updateBase);
  const [read, setRead] = useState<PreviewRead | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const target = targets.find((t) => t.key === targetKey) ?? targets[0];
  const key = target?.key ?? null;
  const activityType = target?.activityType ?? null;
  const phaseId = target?.phaseId ?? null;

  useEffect(() => {
    if (key === null || activityType === null) return;
    // A late answer for a step no longer chosen is dropped.
    const gone = new AbortController();
    const settle = (state: PreviewState): void => {
      if (!gone.signal.aborted) setRead({ key, attempt, state });
    };
    fetchRedoPreview(api, changeRequest.id, { activityType, phaseId }).then(
      (preview) => {
        settle({ kind: 'ready', preview, changed: false });
      },
      (error_: unknown) => {
        settle({
          kind: 'failed',
          message:
            error_ instanceof Error
              ? `What this redo replaces could not be read: ${error_.message}`
              : 'What this redo replaces could not be read.',
        });
      },
    );
    return () => {
      gone.abort();
    };
  }, [api, changeRequest.id, key, activityType, phaseId, attempt]);

  if (target === undefined) return null;

  const state: PreviewState =
    read !== null && read.key === target.key && read.attempt === attempt
      ? read.state
      : { kind: 'loading' };
  const preview = state.kind === 'ready' ? state.preview : null;
  const base = preview?.branch.base ?? null;
  const keptRef =
    nextRequestNumber === null
      ? null
      : `refs/rogo/redo/cr-${String(changeRequest.crNumber)}/${String(nextRequestNumber)}`;
  const branchName = base?.branch ?? changeRequest.targetBranch;
  // The preview's word once it is read; the step's own until then.
  const startsOver = preview?.branch.startsOver ?? target.startsOver === true;

  const redo = async (): Promise<void> => {
    if (preview === null) return;
    setSending(true);
    setError(null);
    try {
      const accepted = await requestRedo(api, changeRequest.id, {
        activityType: target.activityType,
        phaseId: target.phaseId,
        instructions,
        updateBase: updateBase && !startsOver,
        previewToken: preview.previewToken,
        expectedRunId: preview.runId,
      });
      onRedone({ requestNumber: accepted.requestNumber, label: target.label });
    } catch (error_) {
      if (error_ instanceof RedoPreviewChangedError) {
        setRead({
          key: target.key,
          attempt,
          state: { kind: 'ready', preview: error_.preview, changed: true },
        });
      } else {
        setError(errorMessage(error_, 'The redo was not sent.'));
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog
      open
      size="wide"
      title="Redo"
      className="w-[min(90vw,44rem)]"
      onClose={onClose}
      data-testid="redo-dialog"
    >
      <div className="flex flex-col gap-4 text-sm">
        <p className="flex flex-wrap items-baseline gap-x-1.5 text-[13px] text-muted-foreground">
          <span className="font-mono text-xs">CR-{changeRequest.crNumber}</span>
          <span>
            {changeRequest.title}
            {fill.filledFrom === null ? '' : `, filled in from ${fill.filledFrom}`}
          </span>
        </p>

        <Field>
          <Label htmlFor={stepId}>Step</Label>
          <Select
            id={stepId}
            value={target.key}
            onChange={(event) => {
              setTargetKey(event.target.value);
            }}
            disabled={sending}
          >
            {targets.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </Select>
          <FieldHint>
            {startsOver ? (
              <>
                It and every step after it run again, on the latest {branchName}: the branch starts
                over at its head, its intake kept.
              </>
            ) : (
              <>
                It and every step after it run again, on the branch as it was before{' '}
                {midSentence(target.label)} started.
              </>
            )}
          </FieldHint>
        </Field>

        <div className="flex flex-col gap-1.5">
          <span
            id={replacesId}
            className="text-xs font-medium uppercase tracking-wide text-muted-foreground"
          >
            What this replaces
          </span>
          {state.kind === 'ready' && state.changed && (
            <Banner tone="warning" role="alert">
              What this replaces changed after you looked: a step, a ticket, the branch or{' '}
              {branchName} moved. Below is what it replaces now; check it, then redo.
            </Banner>
          )}
          {state.kind === 'loading' && (
            <p
              className="rounded-md border px-3 py-2.5 text-[13px] text-muted-foreground"
              role="status"
            >
              Reading what this redo replaces…
            </p>
          )}
          {state.kind === 'failed' && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-[13px]">
              <span className="text-destructive" role="alert">
                {state.message}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setAttempt((n) => n + 1);
                }}
              >
                Read it again
              </Button>
            </div>
          )}
          {preview !== null && (
            <RedoPreview
              preview={preview}
              updateBase={updateBase && !startsOver}
              keptRef={keptRef}
              labelledBy={replacesId}
            />
          )}
        </div>

        <Field>
          <Label htmlFor={instructionsId}>Instructions</Label>
          <Textarea
            id={instructionsId}
            rows={4}
            maxLength={8000}
            value={instructions}
            placeholder={`What ${midSentence(target.label)} should do differently this time`}
            onChange={(event) => {
              setInstructions(event.target.value);
            }}
            disabled={sending}
          />
          <FieldHint>
            Given to {midSentence(target.label)}’s first cycle, and to no later step: those read
            what it produces.
          </FieldHint>
        </Field>

        {!startsOver && (
          <div className="flex flex-col gap-1.5">
            <Checkbox
              checked={updateBase}
              onCheckedChange={setUpdateBase}
              disabled={sending}
              label={`Update from ${branchName} first`}
            />
            <p className="pl-5 text-[13px] text-muted-foreground" data-testid="redo-update-answer">
              <UpdateAnswer base={base} updateBase={updateBase} />
            </p>
          </div>
        )}

        <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center justify-end gap-2 border-t bg-card px-4 py-3">
          {error === null ? (
            <span className="mr-auto max-w-sm text-xs text-muted-foreground">
              {footHint(preview, keptRef, startsOver ? branchName : null)}
            </span>
          ) : (
            <span className="mr-auto text-[13px] text-destructive" role="alert">
              {error}
            </span>
          )}
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={sending}>
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => void redo()}
            disabled={preview === null || sending}
            data-testid="redo-submit"
          >
            {sending ? 'Redoing…' : 'Redo'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

// The line under Redo's buttons: where the head it replaces is kept — and, starting over
// (`startsOn`, the target branch), where the branch starts.
function footHint(
  preview: RedoPreviewData | null,
  keptRef: string | null,
  startsOn: string | null,
): string {
  if (preview?.branch.resetTo === null)
    return 'The branch is not reset: the step runs on top of it.';
  const where = keptRef === null ? '' : ` as ${keptRef}`;
  if (startsOn !== null) {
    return `The old head is kept${where}; the branch starts over on ${startsOn}’s head.`;
  }
  return `The old head is kept${where}; nothing runs on top of what it replaces.`;
}

type Base = RedoPreviewData['branch']['base'];

// The answer in plain words, when it needs no emphasis; null when it does (merges or conflicts).
function plainUpdateAnswer(base: Base | null, updateBase: boolean): string | null {
  if (base === null) return 'Whether it merges cleanly shows once the preview is read.';
  if (!updateBase) {
    if (base.ahead === 0) return `The branch stays on its base; ${aheadWords(base)}.`;
    const behind = `${String(base.ahead)} ${base.ahead === 1 ? 'commit' : 'commits'}`;
    return `The branch stays on its base, ${behind} behind ${base.branch}.`;
  }
  if (base.ahead === 0) return `${aheadWords(base)} since its base: nothing to merge.`;
  if (base.clean === null) return `${aheadWords(base)}; whether they merge cleanly is not known.`;
  return null;
}

function UpdateAnswer({
  base,
  updateBase,
}: {
  readonly base: Base | null;
  readonly updateBase: boolean;
}) {
  const plain = plainUpdateAnswer(base, updateBase);
  if (plain !== null || base === null) return <span>{plain}</span>;
  if (base.clean === true) {
    return (
      <>
        {`${aheadWords(base)}: `}
        <b className="font-medium text-foreground">they merge cleanly</b>.
      </>
    );
  }
  return (
    <>
      {`${aheadWords(base)}: `}
      {base.headClean === true &&
        'the branch as it is merges cleanly, but from where the redo starts '}
      <b className="font-medium text-destructive">they conflict in</b>{' '}
      {base.conflicts.map((file, index) => (
        <span key={file}>
          {index > 0 && ', '}
          <code className="font-mono text-xs text-foreground">{file}</code>
        </span>
      ))}
      . The redo still runs; the next step fails, naming these files, until you redo again without
      the update, or {base.branch} is fixed.
    </>
  );
}
