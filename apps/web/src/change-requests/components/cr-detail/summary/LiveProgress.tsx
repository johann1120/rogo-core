'use client';

// G · live progress on a running step's Summary (_plans/activity-view-rework/implementation-plan.md
// 4.2): the stages it has gone through, its last few actions and how long it has been running —
// followed on the run's own conversation, as the run's view does (`step-in/StepInPanel.tsx` finds
// the conversation by one read of the step-in offer; `useConversation` follows its room on the
// step's session key, reconnecting and catching up by itself). No new endpoint. A step with no
// headless run, or a run that keeps no thread, shows how long it has run and nothing else.

import { useEffect, useState } from 'react';

import { useConversation } from '@/agent-execution/components/conversation/useConversation';
import { runThreadKey } from '@/change-requests/lib/runThreadClient';
import type { ActivityRecordRow } from '@/change-requests/lib/snapshotTypes';
import { fetchStepInOffer } from '@/change-requests/lib/stepInClient';
import { useNowSeconds } from '@/shared/hooks/useNow';
import { BrowserApiProvider, useBrowserApi } from '@/shared/lib/browserApi';

import type { Digest } from './digest';
import { renderLayout } from './layouts';
import { liveOf } from './live';

export interface LiveProgressProps {
  readonly crId: string;
  // The step's latest record; null while nothing has started it.
  readonly record: ActivityRecordRow | null;
  readonly rounds: number;
  readonly digest: Digest;
  readonly roleName: string;
  readonly apiUrl: string;
  readonly accessToken: string;
}

/** A headless run still going, or stopped for a person: the runs that keep a live thread. */
export function followsThread(record: ActivityRecordRow | null): record is ActivityRecordRow {
  if (record === null) return false;
  const execution = record.inputData?.['execution'];
  const mode =
    execution !== null && typeof execution === 'object' && 'mode' in execution
      ? (execution as { mode?: unknown }).mode
      : undefined;
  return mode === 'headless' && (record.status === 'in_progress' || record.status === 'stepped_in');
}

export function LiveProgress({ apiUrl, accessToken, ...props }: LiveProgressProps) {
  if (!followsThread(props.record)) return <Quiet {...props} />;
  return (
    <BrowserApiProvider apiUrl={apiUrl} accessToken={accessToken}>
      <FindThread {...props} record={props.record} />
    </BrowserApiProvider>
  );
}

type Body = Omit<LiveProgressProps, 'apiUrl' | 'accessToken'>;

// Now, ticking each second while the record is open; null for a record that has ended (its own
// end is its time then).
function useNowMs(record: ActivityRecordRow | null): number | null {
  const seconds = useNowSeconds(record !== null && record.completedAt === null);
  return seconds === null ? null : seconds * 1000;
}

// No thread to follow: how long it has been running, if it started.
function Quiet({ record, rounds, digest }: Body) {
  const nowMs = useNowMs(record);
  return renderLayout('live', digest, 'during', liveOf({ items: [], record, rounds, nowMs }));
}

type Found =
  | { readonly recordId: string; readonly conversationId: string | null }
  | { readonly recordId: string; readonly failed: true };

function FindThread(props: Body & { readonly record: ActivityRecordRow }) {
  const api = useBrowserApi();
  const { crId, record } = props;
  const [found, setFound] = useState<Found | null>(null);

  useEffect(() => {
    let live = true;
    fetchStepInOffer(api, crId, record.id).then(
      (offer) => {
        if (live) setFound({ recordId: record.id, conversationId: offer.conversationId });
      },
      () => {
        if (live) setFound({ recordId: record.id, failed: true });
      },
    );
    return () => {
      live = false;
    };
  }, [api, crId, record.id]);

  // A read for another record (the card moved to another step) is not this one's.
  const current = found?.recordId === record.id ? found : null;
  if (current === null || 'failed' in current || current.conversationId === null) {
    return <Quiet {...props} />;
  }
  return <FollowThread {...props} key={current.conversationId} id={current.conversationId} />;
}

function FollowThread({
  id,
  record,
  rounds,
  digest,
  roleName,
}: Body & { readonly id: string; readonly record: ActivityRecordRow }) {
  const conversation = useConversation({
    id,
    sessionKey: runThreadKey(id),
    roleName: roleName.toLowerCase(),
  });
  const nowMs = useNowMs(record);
  const live = liveOf({
    items: conversation.projection.items,
    record,
    rounds,
    nowMs,
    connected: conversation.session.connected,
  });
  return renderLayout('live', digest, 'during', live);
}
