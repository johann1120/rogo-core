'use client';

// Intake's one view (_plans/conversation-windows-and-detail-level.md, 3.1 and 3.4): the intake's
// room (`IntakeWorkspace`) — its header, the proposal, the conversation with the analyst (the
// question batches, the activity line with Resume, a rework's reason) and the footer — from its
// conversation alone, docked on the intake's page and in its own window. The conversation's id IS
// the intake's; the rest the view reads itself, on the client:
//
//   - the conversation (`GET /api/conversations/:id`): its customer and its ref, `{ workItemId }`;
//   - the intake (`GET /api/cr-intake/intakes/:id`), which `useIntake` keeps current from there;
//   - the work item (`GET /api/work-items/:id`): the header, the footer, making it an Epic;
//   - the customer's repositories (`GET /api/work-items/choices`): names, and making an Epic.
//
// `placement` goes on to the base conversation, which owns the pop-out by it. Registered for
// `cr_intake` by `intakeView.registration.ts`.

import type { ChoicesResponse, IntakeDetail, WorkItem } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import { useEffect, useState } from 'react';

import { fetchConversation } from '@/agent-execution/components/conversation/conversationClient';
import type { ConversationViewProps } from '@/agent-execution/components/conversation/conversationViews';
import { fetchIntake } from '@/change-requests/lib/crIntakeClient';
import { LoadError } from '@/shared/components/ui/load-error';
import { type BrowserApi, useBrowserApi } from '@/shared/lib/browserApi';
import { fetchChoices, fetchWorkItem } from '@/work-tracking/lib/workItemsClient';

import { type IntakeRepository, IntakeWorkspace } from './IntakeWorkspace';

interface IntakeRoom {
  readonly customerId: string;
  readonly workItem: WorkItem;
  readonly initial: IntakeDetail;
  readonly repositories: readonly IntakeRepository[];
}

type IntakeRead =
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed'; readonly error: unknown }
  | { readonly kind: 'read'; readonly room: IntakeRoom };

// An intake conversation's ref: the work item it shapes.
function workItemIdOf(ref: unknown): string | null {
  if (!isRecord(ref)) return null;
  const { workItemId } = ref;
  return typeof workItemId === 'string' ? workItemId : null;
}

// Every repository of the customer's, with its project.
function repositoriesOf(choices: ChoicesResponse): IntakeRepository[] {
  return choices.products.flatMap((product) =>
    product.projects.flatMap((project) =>
      project.repositories.map((repository) => ({
        id: repository.id,
        name: repository.name,
        projectId: project.id,
      })),
    ),
  );
}

async function readRoom(api: BrowserApi, id: string, signal: AbortSignal): Promise<IntakeRoom> {
  const conversation = await fetchConversation(api, id, signal);
  const workItemId = workItemIdOf(conversation.ref);
  const { customerId } = conversation;
  if (customerId === null || workItemId === null) {
    throw new Error('This conversation is not an intake’s.');
  }
  const [initial, workItem, choices] = await Promise.all([
    fetchIntake(api, customerId, id),
    fetchWorkItem(api, customerId, workItemId),
    fetchChoices(api, customerId),
  ]);
  return { customerId, workItem, initial, repositories: repositoriesOf(choices) };
}

// The room's reads, once per conversation.
function useIntakeRoom(conversationId: string): IntakeRead {
  const api = useBrowserApi();
  const [read, setRead] = useState<{ readonly id: string; readonly read: IntakeRead } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    readRoom(api, conversationId, controller.signal).then(
      (room) => {
        if (!controller.signal.aborted) {
          setRead({ id: conversationId, read: { kind: 'read', room } });
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setRead({ id: conversationId, read: { kind: 'failed', error } });
        }
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, conversationId]);
  return read !== null && read.id === conversationId ? read.read : { kind: 'reading' };
}

export function IntakeView({ conversationId, placement }: ConversationViewProps) {
  const read = useIntakeRoom(conversationId);
  if (read.kind === 'reading') {
    return (
      <p className="m-6 text-sm text-muted-foreground" data-testid="intake-view-reading">
        Reading the intake…
      </p>
    );
  }
  if (read.kind === 'failed') {
    return <LoadError className="m-6" what="this intake" error={read.error} />;
  }
  const { room } = read;
  return (
    <IntakeWorkspace
      customerId={room.customerId}
      workItem={room.workItem}
      initial={room.initial}
      repositories={room.repositories}
      placement={placement}
    />
  );
}
