'use client';

// Add system / Edit system (_plans/initiatives-and-epics/detailed-design-stage4.md, 11 "The
// page"): its name, its Auth0 client id, the one customer it files for — or none, for an
// operations System (_plans/cr-retro/hermes-bot-platform.md, 4.1), with the customer its work
// item proposals go to (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.10) — and whether
// it is active. What the form can tell before it sends — a name missing, a client id missing, of the
// wrong shape or another system's — it says under the field; what the api refuses comes back
// the same way. An edit sends only what changed.

import {
  auth0ClientIdSchema,
  type System,
  type SystemUpdateBody,
  type TenantClient,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useId, useRef, useState } from 'react';
import {
  addSystem,
  changeSystem,
  type SystemProblems,
  systemProblemsOf,
} from '@/organization/lib/systemsClient';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { Dialog } from '@/shared/components/ui/dialog';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { Select } from '@/shared/components/ui/select';
import { useBrowserApi } from '@/shared/lib/browserApi';

export interface SystemDraft {
  readonly name: string;
  readonly auth0ClientId: string;
  /** A customer's id, or `OPERATIONS`. */
  readonly customerId: string;
  /** An operations System's proposals customer; empty for none. */
  readonly proposesForCustomerId?: string;
  readonly active: boolean;
}

/** The customer choice that registers an operations System: Rogo's own, of no customer. */
export const OPERATIONS = 'operations';

const customerOf = (draft: SystemDraft): string | null =>
  draft.customerId === OPERATIONS ? null : draft.customerId;

// Only an operations System names where its proposals go; a customer's proposes into its own.
const proposesForOf = (draft: SystemDraft): string | null =>
  draft.customerId === OPERATIONS && (draft.proposesForCustomerId ?? '') !== ''
    ? (draft.proposesForCustomerId ?? null)
    : null;

/** What happened, for the page to say once the dialog is closed. */
export type SystemSaved =
  | {
      readonly kind: 'added';
      readonly system: System;
      /** Why one added switched off is still active: its deactivation failed. */
      readonly stillActive?: string;
    }
  | { readonly kind: 'saved'; readonly system: System };

// The form's own checks, in the page's words; the api holds the same rules.
export function draftProblems(draft: SystemDraft, others: readonly System[]): SystemProblems {
  const problems: { -readonly [K in keyof SystemProblems]: SystemProblems[K] } = {};
  if (draft.name.trim() === '') problems.name = 'Name the system.';
  const clientId = draft.auth0ClientId.trim();
  if (clientId === '') {
    problems.auth0ClientId = 'Paste the application’s Client ID from Auth0.';
  } else {
    const shape = auth0ClientIdSchema.safeParse(clientId);
    if (!shape.success) {
      problems.auth0ClientId = shape.error.issues[0]?.message ?? 'Check the client id.';
    } else if (others.some((system) => system.auth0ClientId === clientId)) {
      problems.auth0ClientId = 'Another system has this client id.';
    }
  }
  if (draft.customerId === '') problems.customerId = 'Pick the customer it files for.';
  return problems;
}

// An edit's body: what differs from the system as it is.
export function changesOf(system: System, draft: SystemDraft): SystemUpdateBody | null {
  const name = draft.name.trim();
  const auth0ClientId = draft.auth0ClientId.trim();
  const body = {
    ...(name === system.name ? {} : { name }),
    ...(auth0ClientId === system.auth0ClientId ? {} : { auth0ClientId }),
    ...(customerOf(draft) === system.customerId ? {} : { customerId: customerOf(draft) }),
    ...(proposesForOf(draft) === (system.proposesForCustomerId ?? null)
      ? {}
      : { proposesForCustomerId: proposesForOf(draft) }),
    ...(draft.active === system.active ? {} : { active: draft.active }),
  };
  return Object.keys(body).length === 0 ? null : body;
}

// What the customer field says under it while nothing is wrong.
function customerHint(customerId: string, noCustomers: boolean): string {
  if (customerId === OPERATIONS) {
    return 'Rogo’s own: it reads Rogo-wide facts through the ops toolset, and nothing of any customer.';
  }
  if (noCustomers) {
    return 'There is no customer yet. Add a client and a customer under Org, or pick Rogo operations.';
  }
  return 'The one customer it files for. Its client is taken from the customer.';
}

function failureWords(error: unknown): string {
  const why = errorMessage(error, 'the request failed');
  return `It was not saved: ${why}. Try again.`;
}

export function SystemDialog({
  open,
  system,
  systems,
  clients,
  customerId,
  onClose,
  onSaved,
}: {
  /** Kept mounted once closed, so the dialog closes itself and gives focus back. */
  readonly open: boolean;
  /** The system to edit; absent to add one. */
  readonly system?: System | undefined;
  /** Every system: a client id another one has is refused before it is sent. */
  readonly systems: readonly System[];
  /** The customers to pick from, under their clients. */
  readonly clients: readonly TenantClient[];
  /** A new system's customer: the one in the header. */
  readonly customerId: string | null;
  readonly onClose: () => void;
  readonly onSaved: (saved: SystemSaved) => void;
}) {
  const api = useBrowserApi();
  const ids = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const customers = clients.flatMap((client) => client.customers);
  const firstCustomer =
    customers.find((customer) => customer.id === customerId)?.id ?? customers[0]?.id ?? '';
  const [draft, setDraft] = useState<SystemDraft>(
    system === undefined
      ? { name: '', auth0ClientId: '', customerId: firstCustomer, active: true }
      : {
          name: system.name,
          auth0ClientId: system.auth0ClientId ?? '',
          customerId: system.customerId ?? OPERATIONS,
          proposesForCustomerId: system.proposesForCustomerId ?? '',
          active: system.active,
        },
  );
  const [problems, setProblems] = useState<SystemProblems>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // The dialog has opened by now (its effect runs first): the name takes focus, not the ×.
  useEffect(() => {
    if (open) nameRef.current?.focus();
  }, [open]);

  const set = (change: Partial<SystemDraft>): void => {
    setDraft((was) => ({ ...was, ...change }));
  };

  const others = systems.filter((other) => other.id !== system?.id);
  const noCustomers = customers.length === 0;

  // Null when an edit changed nothing: there is nothing to send.
  const persist = async (): Promise<SystemSaved | null> => {
    if (system === undefined) {
      const added = await addSystem(api, {
        name: draft.name.trim(),
        auth0ClientId: draft.auth0ClientId.trim(),
        customerId: customerOf(draft),
        ...(proposesForOf(draft) === null ? {} : { proposesForCustomerId: proposesForOf(draft) }),
      });
      if (draft.active) return { kind: 'added', system: added };
      // A system is added active; one added switched off is deactivated at once. It is added
      // either way, so a failure here is said beside that, not as the add's.
      try {
        return { kind: 'added', system: await changeSystem(api, added.id, { active: false }) };
      } catch (error) {
        const why = errorMessage(error, 'the request failed');
        return { kind: 'added', system: added, stillActive: why };
      }
    }
    const body = changesOf(system, draft);
    if (body === null) return null;
    return { kind: 'saved', system: await changeSystem(api, system.id, body) };
  };

  const save = async (): Promise<void> => {
    const found = draftProblems(draft, others);
    setProblems(found);
    setFailure(null);
    if (Object.keys(found).length > 0) return;
    setSaving(true);
    try {
      const result = await persist();
      setSaving(false);
      if (result === null) onClose();
      else onSaved(result);
    } catch (error) {
      setSaving(false);
      const refused = systemProblemsOf(error);
      if (refused === null) setFailure(failureWords(error));
      else setProblems(refused);
    }
  };

  const nameId = `${ids}-name`;
  const clientId = `${ids}-client`;
  const customerFieldId = `${ids}-customer`;
  const proposalsFieldId = `${ids}-proposals`;
  const hintOf = (field: keyof SystemProblems, hint: string) => {
    // eslint-disable-next-line security/detect-object-injection -- a field of the closed type
    const problem = problems[field];
    return problem === undefined ? (
      <FieldHint id={`${ids}-${field}-hint`}>{hint}</FieldHint>
    ) : (
      <FieldHint id={`${ids}-${field}-hint`} tone="error">
        {problem}
      </FieldHint>
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={<span id={`${ids}-title`}>{system === undefined ? 'Add system' : 'Edit system'}</span>}
      aria-labelledby={`${ids}-title`}
      className="w-[min(31rem,90vw)]"
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        className="flex flex-col gap-4"
      >
        <div className="flex flex-col gap-3">
          <Field>
            <Label htmlFor={nameId}>Name</Label>
            <Input
              ref={nameRef}
              id={nameId}
              value={draft.name}
              maxLength={120}
              placeholder="e.g. Postmortems"
              autoComplete="off"
              aria-invalid={problems.name === undefined ? undefined : true}
              aria-describedby={`${ids}-name-hint`}
              onChange={(event) => {
                set({ name: event.target.value });
              }}
            />
            {hintOf('name', 'Shown beside every work item it files.')}
          </Field>
          <Field>
            <Label htmlFor={clientId}>Auth0 client id</Label>
            <Input
              id={clientId}
              value={draft.auth0ClientId}
              maxLength={128}
              placeholder="The application’s Client ID in Auth0"
              autoComplete="off"
              spellCheck={false}
              className="font-mono text-[13px]"
              aria-invalid={problems.auth0ClientId === undefined ? undefined : true}
              aria-describedby={`${ids}-auth0ClientId-hint`}
              onChange={(event) => {
                set({ auth0ClientId: event.target.value });
              }}
            />
            {hintOf('auth0ClientId', 'A token from an unknown or inactive client is refused.')}
          </Field>
          <Field>
            <Label htmlFor={customerFieldId}>Customer</Label>
            <Select
              id={customerFieldId}
              value={draft.customerId}
              aria-invalid={problems.customerId === undefined ? undefined : true}
              aria-describedby={`${ids}-customerId-hint`}
              onChange={(event) => {
                set({ customerId: event.target.value });
              }}
            >
              {clients
                .filter((client) => client.customers.length > 0)
                .map((client) => (
                  <optgroup key={client.id} label={client.name}>
                    {client.customers.map((customer) => (
                      <option key={customer.id} value={customer.id}>
                        {customer.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              <optgroup label="Rogo">
                <option value={OPERATIONS}>Rogo operations — no customer</option>
              </optgroup>
            </Select>
            {hintOf('customerId', customerHint(draft.customerId, noCustomers))}
          </Field>
          {draft.customerId === OPERATIONS ? (
            <Field>
              <Label htmlFor={proposalsFieldId}>Proposals go to</Label>
              <Select
                id={proposalsFieldId}
                value={draft.proposesForCustomerId ?? ''}
                aria-invalid={problems.proposesForCustomerId === undefined ? undefined : true}
                aria-describedby={`${ids}-proposesForCustomerId-hint`}
                onChange={(event) => {
                  set({ proposesForCustomerId: event.target.value });
                }}
              >
                <option value="">Nowhere — its proposals are refused</option>
                {clients
                  .filter((client) => client.customers.length > 0)
                  .map((client) => (
                    <optgroup key={client.id} label={client.name}>
                      {client.customers.map((customer) => (
                        <option key={customer.id} value={customer.id}>
                          {customer.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
              </Select>
              {hintOf(
                'proposesForCustomerId',
                'The customer whose Work items page shows the work items its bots propose. Nothing is filed until a person accepts one there.',
              )}
            </Field>
          ) : null}
          <Checkbox
            label="Active"
            checked={draft.active}
            onCheckedChange={(active) => {
              set({ active });
            }}
          />
        </div>
        {failure === null ? null : (
          <FieldHint tone="error" role="alert">
            {failure}
          </FieldHint>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={saving}>
            {system === undefined ? 'Add system' : 'Save'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
