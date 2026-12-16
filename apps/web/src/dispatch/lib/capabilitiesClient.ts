// Capabilities from the browser (_plans/initiatives-and-epics/detailed-design-stage4.md, 10):
// the routes under `/api/capabilities`. One functional area across repositories — a customer's
// capability groups functional areas of its repositories, and the Dashboard counts them as one.
//
// Every write answers with the whole page again (the capabilities with their members named, and
// the suggestions above them), so the screen shows what the api holds after it, never a guess.
// A refusal arrives as a `BrowserApiError`; `capabilityProblem` says which field it belongs to,
// in words a person can act on.

import type {
  Capability,
  CapabilityBody,
  CapabilityMember,
  CapabilitySuggestion,
} from '@rogo/api-schemas';

import { type BrowserApi, BrowserApiError, browserFetch } from '../../shared/lib/browserApi';

export interface CapabilitiesPage {
  readonly capabilities: Capability[];
  readonly suggestions: CapabilitySuggestion[];
}

interface Envelope<T> {
  data: T;
}

const q = (value: string): string => encodeURIComponent(value);

/** The customer's capabilities, with their members named, and the suggestions. */
export async function fetchCapabilities(
  api: BrowserApi,
  customerId: string,
): Promise<CapabilitiesPage> {
  const envelope = await browserFetch<Envelope<CapabilitiesPage>>(
    api,
    `/api/capabilities?customerId=${q(customerId)}`,
  );
  return envelope.data;
}

/** Add a capability; the page as it is after. */
export async function createCapability(
  api: BrowserApi,
  body: CapabilityBody,
): Promise<CapabilitiesPage> {
  const envelope = await browserFetch<Envelope<CapabilitiesPage>>(api, '/api/capabilities', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return envelope.data;
}

/** Replace a capability whole (its name, purpose and members); the page as it is after. */
export async function updateCapability(
  api: BrowserApi,
  id: string,
  body: CapabilityBody,
): Promise<CapabilitiesPage> {
  const envelope = await browserFetch<Envelope<CapabilitiesPage>>(
    api,
    `/api/capabilities/${q(id)}`,
    { method: 'PUT', body: JSON.stringify(body) },
  );
  return envelope.data;
}

/** Delete a capability. Its members count per repository again; no work item changes. */
export async function deleteCapability(
  api: BrowserApi,
  customerId: string,
  id: string,
): Promise<void> {
  await browserFetch<undefined>(api, `/api/capabilities/${q(id)}?customerId=${q(customerId)}`, {
    method: 'DELETE',
  });
}

/** What making a suggestion sends: its name, no purpose, the functional area in each repository. */
export function suggestionBody(
  customerId: string,
  suggestion: CapabilitySuggestion,
): CapabilityBody {
  return {
    customerId,
    name: suggestion.name,
    purpose: null,
    members: suggestion.members.map(
      ({ repositoryId, functionalAreaId }): CapabilityMember => ({
        repositoryId,
        functionalAreaId,
      }),
    ),
  };
}

/** Make a suggestion a capability, in one click. */
export function makeSuggestion(
  api: BrowserApi,
  customerId: string,
  suggestion: CapabilitySuggestion,
): Promise<CapabilitiesPage> {
  return createCapability(api, suggestionBody(customerId, suggestion));
}

/** A refusal, placed on the field it is about; `general` for the rest. */
export interface CapabilityProblem {
  readonly field: 'name' | 'members' | 'general';
  readonly message: string;
  /** The members the api named (`IN_ANOTHER_CAPABILITY`, `OUTSIDE_CUSTOMER`). */
  readonly members: readonly CapabilityMember[];
}

function membersOf(details: unknown): CapabilityMember[] {
  if (typeof details !== 'object' || details === null || !('members' in details)) return [];
  const { members } = details as { members?: unknown };
  if (!Array.isArray(members)) return [];
  return members.filter(
    (m): m is CapabilityMember =>
      typeof m === 'object' &&
      m !== null &&
      typeof (m as CapabilityMember).repositoryId === 'string' &&
      typeof (m as CapabilityMember).functionalAreaId === 'string',
  );
}

/** What went wrong with a write, for the dialog or the page to say. */
export function capabilityProblem(error: unknown, customerName: string): CapabilityProblem {
  if (!(error instanceof BrowserApiError)) {
    return {
      field: 'general',
      message: 'The api did not answer. Try again.',
      members: [],
    };
  }
  const members = membersOf(error.details);
  if (error.code === 'NAME_TAKEN') {
    return {
      field: 'name',
      message: `${customerName} already has a capability of that name.`,
      members,
    };
  }
  if (error.code === 'IN_ANOTHER_CAPABILITY') {
    return { field: 'members', message: error.message, members };
  }
  if (error.code === 'OUTSIDE_CUSTOMER') {
    return {
      field: 'members',
      message: `A member is in a repository that is not ${customerName}'s. Remove it.`,
      members,
    };
  }
  if (error.code === 'NOT_FOUND') {
    return {
      field: 'general',
      message: 'This capability was deleted meanwhile. Close this and reload the page.',
      members,
    };
  }
  return { field: 'general', message: error.message, members };
}
