'use server';

import {
  type Agent,
  agentTypeSchema,
  assignmentLevelSchema,
  type CreateAgentBody,
  type SubscriptionLink,
  scopeLevelSchema,
  subscriptionFallbacksSchema,
  type UpsertActivityAssignmentBody,
} from '@rogo/api-schemas';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { ApiError } from '@/shared/lib/apiClient';
import { serverFetch } from '@/shared/lib/serverFetch';

interface DataEnvelope<T> {
  data: T;
}

const agentFieldsSchema = z.object({
  description: z.string().optional(),
  type: agentTypeSchema,
  // Required for `model` (the API refuses `model` on `no-model`); the other
  // three kinds always send `no-model` — `CreateAgentInline` sets it, never
  // the operator.
  profile: z.string().min(1),
  isActive: z.boolean(),
  // The subscription chain (subscription-fallback D4, R3): sent only when there
  // are links; the API checks them.
  subscriptionFallbacks: subscriptionFallbacksSchema.optional(),
});

export interface CreateAgentInput {
  description: string;
  type: string;
  profile: string;
  isActive: boolean;
  subscriptionFallbacks?: SubscriptionLink[];
}

// Inline agent creation, from the Activities tab's picker (admin-ui-
// execution-and-defaults Phase 10 — there is no separate Agents page).
// Returns the created row so the caller can select it immediately, without
// waiting on a server-data refetch.
export async function createAgentAction(input: CreateAgentInput): Promise<Agent> {
  const parsed = agentFieldsSchema.parse(input);
  const body: CreateAgentBody = {
    type: parsed.type,
    configuration: {
      profile: parsed.profile,
      parameters: {},
      ...(parsed.subscriptionFallbacks !== undefined &&
        parsed.subscriptionFallbacks.length > 0 && {
          subscriptionFallbacks: parsed.subscriptionFallbacks,
        }),
    },
    isActive: parsed.isActive,
    ...(parsed.description !== '' && { description: parsed.description }),
  };
  const res = await serverFetch<DataEnvelope<Agent>>('/api/agents', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  revalidatePath('/activities');
  revalidatePath('/change-requests/[id]/activities', 'page');
  return res.data;
}

const setAssignmentSchema = z.object({
  activityType: z.string().min(1),
  agentId: z.uuid().nullable(),
  scopeLevel: scopeLevelSchema,
  scopeId: z.uuid().nullable(),
  // Part of the row's identity, not a property of it: null addresses the
  // every-level row, 1/2/3 the row for that assurance level.
  assuranceLevel: assignmentLevelSchema.nullable(),
  // A review panel's members, in order (_plans/review-panels.md, 6.1); with
  // members `agentId` is the consolidator. [] makes the row one agent again
  // (clearing a panel); absent leaves the API's default, which is the same.
  panelMemberIds: z.array(z.uuid()).optional(),
});

export interface SetAssignmentInput {
  activityType: string;
  agentId: string | null;
  scopeLevel: UpsertActivityAssignmentBody['scopeLevel'];
  scopeId: string | null;
  assuranceLevel: 1 | 2 | 3 | null;
  panelMemberIds?: string[];
}

// The API refuses a save it cannot honour — a panel of the wrong size, an
// agent on it twice, a person or a session on it, an activity with no
// consolidate mode, an L3 reviewer (or a whole panel) on the producer's model
// family — with a plain sentence in a 422. That sentence is the whole answer,
// so it is returned rather than thrown: a thrown server action is masked in
// production, and the editor would show nothing (`agents/actions.ts`).
export async function setAssignmentAction(
  input: SetAssignmentInput,
): Promise<{ error: string | null }> {
  const body: UpsertActivityAssignmentBody = setAssignmentSchema.parse(input);
  try {
    await serverFetch('/api/activity-assignments', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  } catch (error) {
    if (error instanceof ApiError) return { error: error.message };
    throw error;
  }
  revalidatePath('/activities');
  revalidatePath('/change-requests/[id]/activities', 'page');
  return { error: null };
}

// "Clear this override" — only ever called when `from === scope` (StepRow /
// StepEditor gate it), so the id is always the row set AT the scope being
// viewed, never an inherited ancestor's.
export async function clearAssignmentAction(assignmentId: string): Promise<void> {
  await serverFetch(`/api/activity-assignments/${assignmentId}`, { method: 'DELETE' });
  revalidatePath('/activities');
  revalidatePath('/change-requests/[id]/activities', 'page');
}

// "Apply the default policy" at global scope — one call fills a global
// assignment for every activity that has none, and changes none that does
// (`_plans/system-processing-status.md` Phase 2). This is what makes a `down`
// system correctable: the readiness check can name 29 unassigned activities,
// and clicking through them one `PUT` at a time is not a fix.
export async function applyGlobalDefaultsAction(): Promise<{ created: string[] }> {
  const res = await serverFetch<DataEnvelope<{ created: string[]; keptExisting: number }>>(
    '/api/activity-assignments/apply-global-defaults',
    { method: 'POST' },
  );
  revalidatePath('/activities');
  revalidatePath('/change-requests/[id]/activities', 'page');
  return { created: res.data.created };
}
