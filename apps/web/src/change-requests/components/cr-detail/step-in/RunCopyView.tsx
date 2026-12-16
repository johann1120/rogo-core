'use client';

// The `run_copy` purpose's one view (_plans/conversation-windows-and-detail-level.md, 3.4): a
// person's copy of a running headless step, from its conversation alone — docked under the run's
// thread (`RunView`'s copies) and in its own window, the same pieces in both (`RunCopyPanel`). What
// it loads, and from where:
//
//   ref       the conversation (`fetchConversation`): `{ changeRequestId, activityRecordId,
//             stepInId, runKey }`
//   the copy  the change request's step-ins (`listStepIns`), by `stepInId` — read on mount and again
//             after Close; there is no read of one step-in
//   the run   the change request (`useCrRead`): the record's status (a note reaches it only while
//             it runs) and who it is (its activity's label)
//
// A note and Close go through `stepInClient`. A closed copy leaves the card; its window keeps the
// thread, read-only.

import type { StepInWire } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useCallback, useEffect, useState } from 'react';

import type {
  ConversationPlacement,
  ConversationViewProps,
} from '@/agent-execution/components/conversation/conversationViews';
import { useCrRead } from '@/change-requests/hooks/useCrRead';
import { activityLabel, activityLabels } from '@/change-requests/lib/activityLabel';
import { closeCopy, listStepIns, sendNote } from '@/change-requests/lib/stepInClient';
import { Banner } from '@/shared/components/ui/banner';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';

import { RunCopyPanel } from './RunCopyPanel';
import { runRecordOf } from './runRecord';
import { useConversationRef } from './useConversationRef';

// A `run_copy` conversation's `ref`: its change request, the record it copies, its step-in.
function runCopyRefOf(ref: unknown): {
  readonly changeRequestId: string;
  readonly activityRecordId: string;
  readonly stepInId: string;
} | null {
  if (ref === null || typeof ref !== 'object') return null;
  const { changeRequestId, activityRecordId, stepInId } = ref as Record<string, unknown>;
  if (
    typeof changeRequestId !== 'string' ||
    typeof activityRecordId !== 'string' ||
    typeof stepInId !== 'string'
  ) {
    return null;
  }
  return { changeRequestId, activityRecordId, stepInId };
}

export function RunCopyView({ conversationId, placement }: ConversationViewProps) {
  const read = useConversationRef(conversationId);
  if (read.state === 'reading') return <Notice placement={placement}>Reading the copy…</Notice>;
  if (read.state === 'failed') return <Notice placement={placement}>{read.error}</Notice>;
  const ref = runCopyRefOf(read.ref);
  if (ref === null) {
    return <Notice placement={placement}>This conversation names no copy of a run.</Notice>;
  }
  return (
    <CopyOnCr
      conversationId={conversationId}
      placement={placement}
      crId={ref.changeRequestId}
      recordId={ref.activityRecordId}
      stepInId={ref.stepInId}
    />
  );
}

function CopyOnCr({
  conversationId,
  placement,
  crId,
  recordId,
  stepInId,
}: ConversationViewProps & {
  readonly crId: string;
  readonly recordId: string;
  readonly stepInId: string;
}) {
  const api = useBrowserApi();
  const { snapshot, error: crError } = useCrRead(crId);
  const copy = useCopy(crId, stepInId);

  if (snapshot === null || copy.read === null) {
    const why = crError ?? copy.error;
    return <Notice placement={placement}>{why ?? 'Reading the copy…'}</Notice>;
  }
  const closed = copy.read?.outcome !== 'open';
  // Closed: off the card; its window keeps the thread to read.
  if (closed && placement !== 'window') return null;
  const record = runRecordOf(snapshot, recordId);
  const roleName = activityLabel(activityLabels(snapshot), record?.activityType ?? 'run');
  return (
    <div
      className={cn('flex flex-col gap-2', placement === 'window' && 'min-h-0 flex-1')}
      data-testid="run-copy-view"
      data-placement={placement}
    >
      {crError === null ? null : (
        <Banner tone="warning" variant="strip">
          {crError}
        </Banner>
      )}
      <RunCopyPanel
        conversationId={conversationId}
        roleName={roleName}
        runRunning={record?.status === 'in_progress'}
        closed={closed}
        placement={placement}
        onNote={async (text) => {
          await sendNote(api, stepInId, text);
        }}
        onClose={async () => {
          await closeCopy(api, stepInId);
          copy.reread();
        }}
      />
    </div>
  );
}

// The copy's step-in, from the change request's: null until read; `undefined` when it is not
// there (no longer the person's to see).
function useCopy(
  crId: string,
  stepInId: string,
): {
  readonly read: StepInWire | undefined | null;
  readonly error: string | null;
  readonly reread: () => void;
} {
  const api = useBrowserApi();
  const [read, setRead] = useState<StepInWire | undefined | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` is the trigger — Close reads it again
  useEffect(() => {
    let live = true;
    listStepIns(api, crId).then(
      (stepIns) => {
        if (!live) return;
        setRead(stepIns.find((s) => s.id === stepInId));
        setError(null);
      },
      (error_: unknown) => {
        if (live) setError(errorMessage(error_, 'The copy could not be read'));
      },
    );
    return () => {
      live = false;
    };
  }, [api, crId, stepInId, tick]);
  const reread = useCallback(() => {
    setTick((n) => n + 1);
  }, []);
  return { read, error, reread };
}

function Notice({
  placement,
  children,
}: {
  readonly placement: ConversationPlacement;
  readonly children: string;
}) {
  return (
    <p
      className={cn('text-sm text-muted-foreground', placement === 'window' && 'm-auto')}
      data-testid="run-copy-view-notice"
    >
      {children}
    </p>
  );
}
