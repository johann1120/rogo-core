'use server';

import {
  type Agent,
  agentTypeSchema,
  type CreateAgentBody,
  effortSchema,
  type SubscriptionLink,
  subscriptionFallbacksSchema,
  type UpdateAgentBody,
} from '@rogo/api-schemas';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { ApiError } from '@/shared/lib/apiClient';
import { serverFetch } from '@/shared/lib/serverFetch';

interface DataEnvelope<T> {
  data: T;
}

const createSchema = z.object({
  description: z.string().optional(),
  type: agentTypeSchema,
  // Required for `model` (the API refuses `model` on `no-model`); the other
  // three kinds always send `no-model`. Never the operator's to type.
  profile: z.string().min(1),
  // The operator's own effort pick, overriding the named profile's. `null` =
  // send none and let the harness use its own default. Always sent, never
  // omitted, so the profile's preset effort can be deliberately cleared.
  effort: effortSchema.nullable(),
  fast: z.boolean().optional(),
  // The model entry a routed harness runs (llm-provider-design D4): the API
  // takes the model, family, window and credential from it and its provider,
  // the run shape from `profile`. Absent for a harness that owns its model
  // access (Claude Code), whose model is the profile's.
  modelEntryId: z.string().min(1).optional(),
  // The entries a run falls back to, in order (llm-provider-design D7): sent
  // only when there are any. The API refuses a chain that breaks its rules.
  fallbackEntryIds: z.array(z.string().min(1)).optional(),
  // The subscription chain (subscription-fallback D4): sent only when there are
  // links. The API refuses a chain that breaks its rules.
  subscriptionFallbacks: subscriptionFallbacksSchema.optional(),
});

export interface NewAgentInput {
  description: string;
  type: string;
  profile: string;
  effort: z.infer<typeof effortSchema> | null;
  fast?: boolean;
  modelEntryId?: string;
  fallbackEntryIds?: string[];
  subscriptionFallbacks?: SubscriptionLink[];
}

// Every page that shows an agent — the roster here, the Activities picker,
// the CR's own tab — re-reads after a write, so a created or deleted agent
// is visible everywhere at once rather than only where it happened.
function revalidateEverywhereAnAgentShows(): void {
  revalidatePath('/agents');
  revalidatePath('/activities');
  revalidatePath('/change-requests/[id]/activities', 'page');
}

export async function createAgentAction(input: NewAgentInput): Promise<Agent> {
  const parsed = createSchema.parse(input);
  const body: CreateAgentBody = {
    type: parsed.type,
    // A row column of its own, beside the profile rather than inside it — it
    // is what the harness is told at run time and what the computed name ends
    // with (`claude-session-system-sonnet-5-high`).
    effort: parsed.effort,
    ...(parsed.fast !== undefined && { fast: parsed.fast }),
    // The wire still carries the catalog profile id; the API resolves it into
    // the row's own harness/model/mode/effort columns, the model from the
    // entry when one is named. No name is sent — an agent's name is computed
    // from those attributes.
    configuration: {
      profile: parsed.profile,
      parameters: {},
      ...(parsed.modelEntryId !== undefined && { modelEntryId: parsed.modelEntryId }),
      ...(parsed.fallbackEntryIds !== undefined &&
        parsed.fallbackEntryIds.length > 0 && { fallbackEntryIds: parsed.fallbackEntryIds }),
      ...(parsed.subscriptionFallbacks !== undefined &&
        parsed.subscriptionFallbacks.length > 0 && {
          subscriptionFallbacks: parsed.subscriptionFallbacks,
        }),
    },
    isActive: true,
    ...(parsed.description !== '' && { description: parsed.description }),
  };
  const res = await serverFetch<DataEnvelope<Agent>>('/api/agents', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  revalidateEverywhereAnAgentShows();
  return res.data;
}

// Effort is the one attribute of an existing agent that is editable in place:
// the rest (harness, model, mode) IS which agent this is, and changing one
// would make this row a different agent rather than the same one configured
// differently. Effort is how hard THIS agent thinks — and because the name is
// computed, saving one renames the row (`claude-session-system-sonnet-5` →
// `claude-session-system-sonnet-5-high`), which is the point.
//
// The API's 409 (an agent with these attributes already exists) is returned
// rather than thrown, same as delete: it is the whole answer, and a thrown
// server action is masked in production.
export async function setAgentEffortAction(
  id: string,
  effort: string,
): Promise<{ error: string | null }> {
  const parsed = z.object({ id: z.uuid(), effort: effortSchema }).parse({ id, effort });
  return await updateAgent(parsed.id, { effort: parsed.effort });
}

export async function setAgentFastAction(
  id: string,
  fast: boolean,
): Promise<{ error: string | null }> {
  const parsed = z.object({ id: z.uuid(), fast: z.boolean() }).parse({ id, fast });
  return await updateAgent(parsed.id, { fast: parsed.fast });
}

async function updateAgent(id: string, body: UpdateAgentBody): Promise<{ error: string | null }> {
  try {
    await serverFetch(`/api/agents/${id}`, { method: 'PUT', body: JSON.stringify(body) });
  } catch (error) {
    if (error instanceof ApiError) return { error: error.message };
    throw error;
  }
  revalidateEverywhereAnAgentShows();
  return { error: null };
}

// The API refuses to delete an agent anything still points at — an
// assignment at any scope, a run record, a session — and says which in the
// 409. That message is the only thing the operator needs, so it is returned
// rather than thrown: a thrown server action is masked in production, and
// "something went wrong" is not the answer to "why can't I delete this".
export async function deleteAgentAction(id: string): Promise<{ error: string | null }> {
  try {
    await serverFetch(`/api/agents/${id}`, { method: 'DELETE' });
  } catch (error) {
    if (error instanceof ApiError) return { error: error.message };
    throw error;
  }
  revalidateEverywhereAnAgentShows();
  return { error: null };
}
