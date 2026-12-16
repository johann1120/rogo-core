'use client';

// Add or edit a capability (_plans/initiatives-and-epics/detailed-design-stage4.md, 10, "The
// page"): a name, a purpose, and its members — functional areas picked across the customer's
// repositories. The picked ones are chips above the list, each removable; the list is a search
// over every repository's tree (level 3 folded until a search, which shows each row's path), and a
// functional area another capability has (itself, or on its branch of the tree) cannot be picked
// and says by which. A member no longer in its code map stays a chip, marked, until someone
// removes it; one saved under a former id reads, and is ticked, as what it became.
//
// Checked here first (a name, not another capability's, a member at least); what the api still
// refuses lands on the field it is about. Mounted only while open, so it starts fresh each time.

import type { Capability, CapabilityMember, RepositoryFunctionalAreas } from '@rogo/api-schemas';
import { type SyntheticEvent, useEffect, useId, useRef, useState } from 'react';
import type { CapabilityProblem } from '@/dispatch/lib/capabilitiesClient';
import { chosenKeys, resolveArea } from '@/governance/components/functional-areas/areaTree';
import { FunctionalAreaChip } from '@/governance/components/functional-areas/FunctionalAreaChips';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Combobox } from '@/shared/components/ui/combobox';
import { Dialog } from '@/shared/components/ui/dialog';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { Textarea } from '@/shared/components/ui/textarea';

import {
  type CapabilityDraft,
  checkDraft,
  type DraftErrors,
  memberKey,
  memberOptions,
  membersOf,
} from './capabilitiesModel';

export interface CapabilityDialogProps {
  /** The capability to edit; null to add one. */
  readonly editing: Capability | null;
  /** Every capability of the customer: the taken functional areas, the names in use. */
  readonly capabilities: readonly Capability[];
  /** The customer's repositories and their code maps. */
  readonly repositories: readonly RepositoryFunctionalAreas[];
  readonly customerName: string;
  readonly onClose: () => void;
  /** Sends the draft; the problem to show, or null when it went. */
  readonly onSave: (draft: CapabilityDraft) => Promise<CapabilityProblem | null>;
}

// The errors without one field's.
function without(errors: DraftErrors, field: keyof DraftErrors): DraftErrors {
  return Object.fromEntries(Object.entries(errors).filter(([key]) => key !== field));
}

// A refusal, on the field it is about.
function errorsOf(problem: CapabilityProblem): DraftErrors {
  if (problem.field === 'name') return { name: problem.message };
  if (problem.field === 'members') return { members: problem.message };
  return { general: problem.message };
}

function membersOfCapability(capability: Capability | null): CapabilityMember[] {
  return (capability?.members ?? []).map(({ repositoryId, functionalAreaId }) => ({
    repositoryId,
    functionalAreaId,
  }));
}

export function CapabilityDialog({
  editing,
  capabilities,
  repositories,
  customerName,
  onClose,
  onSave,
}: CapabilityDialogProps) {
  const [name, setName] = useState(editing?.name ?? '');
  const [purpose, setPurpose] = useState(editing?.purpose ?? '');
  const [members, setMembers] = useState<CapabilityMember[]>(() => membersOfCapability(editing));
  const [errors, setErrors] = useState<DraftErrors>({});
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const self = editing?.id ?? null;
  const title = editing === null ? 'Add capability' : 'Edit capability';

  // `Dialog`'s effect has put focus on its Close by now (a child's effects run first): the name
  // is what a person types first.
  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  const pick = (next: CapabilityMember[]): void => {
    setMembers(next);
    if (errors.members !== undefined) setErrors(without(errors, 'members'));
  };

  const submit = async (event: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (saving) return;
    const draft: CapabilityDraft = { name, purpose, members };
    const found = checkDraft(draft, capabilities, self, customerName);
    if (found.name !== undefined || found.members !== undefined) {
      setErrors(found);
      if (found.name !== undefined) nameRef.current?.focus();
      return;
    }
    setErrors({});
    setSaving(true);
    const problem = await onSave(draft);
    setSaving(false);
    if (problem === null) return;
    setErrors(errorsOf(problem));
    if (problem.field === 'name') nameRef.current?.focus();
  };

  const nameError = errors.name;
  const membersError = errors.members;

  return (
    <Dialog
      open
      size="wide"
      title={<span id={titleId}>{title}</span>}
      aria-labelledby={titleId}
      className="w-[min(90vw,36rem)]"
      onClose={onClose}
    >
      <form
        noValidate
        aria-label={editing === null ? 'Add capability' : `Edit ${editing.name}`}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <Field>
          <Label htmlFor="cap-name">Name</Label>
          <Input
            ref={nameRef}
            id="cap-name"
            value={name}
            maxLength={120}
            placeholder="e.g. Payments"
            aria-invalid={nameError === undefined ? undefined : true}
            aria-describedby={nameError === undefined ? undefined : 'cap-name-error'}
            onChange={(event) => {
              setName(event.target.value);
              if (nameError !== undefined) setErrors(without(errors, 'name'));
            }}
          />
          {nameError === undefined ? null : (
            <FieldHint id="cap-name-error" tone="error">
              {nameError}
            </FieldHint>
          )}
        </Field>
        <Field>
          <Label htmlFor="cap-purpose">Purpose</Label>
          <Textarea
            id="cap-purpose"
            rows={2}
            value={purpose}
            maxLength={600}
            placeholder="What this capability does for the customer, in a sentence"
            onChange={(event) => {
              setPurpose(event.target.value);
            }}
          />
        </Field>
        <Field>
          <Label htmlFor="cap-members">Members</Label>
          {members.length === 0 ? null : (
            <ul aria-label="Picked members" className="flex flex-wrap gap-1">
              {members.map((member) => (
                <li key={memberKey(member)} className="flex max-w-full">
                  <FunctionalAreaChip
                    resolved={resolveArea(repositories, member)}
                    showRepository
                    disabled={saving}
                    onRemove={() => {
                      pick(members.filter((m) => memberKey(m) !== memberKey(member)));
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
          <div
            data-invalid={membersError === undefined ? undefined : true}
            className="overflow-hidden rounded-md border data-invalid:border-destructive"
          >
            <Combobox
              id="cap-members"
              multiple
              options={memberOptions(repositories, capabilities, self)}
              value={chosenKeys(repositories, members)}
              label="Members: find a functional area in any repository"
              placeholder="Find a functional area in any repository"
              emptyText="Nothing matches."
              onValueChange={(keys) => {
                pick(membersOf(keys, members, repositories));
              }}
            />
          </div>
          <FieldHint
            id="cap-members-hint"
            tone={membersError === undefined ? 'muted' : 'error'}
            role={membersError === undefined ? undefined : 'alert'}
          >
            {membersError ??
              `From any repository of ${customerName}. A functional area belongs to one capability at most, and so does every branch of the tree under it.`}
          </FieldHint>
        </Field>
        {errors.general === undefined ? null : (
          <Banner tone="destructive" role="alert" className="text-[13px]">
            {errors.general}
          </Banner>
        )}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={saving}>
            {editing === null ? 'Add capability' : 'Save'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
