// @vitest-environment jsdom

// The form binding (_plans/target-chat-and-attachments.md, 6.1, 6.2, 6.4): the newest undecided
// proposal per field is pending; Accept applies the value through the form's own `apply` and then
// records the decision, a list as a list; Dismiss records only; a field that moved since the
// proposal says "changed since" and Accept asks before replacing it; with nothing pending, or no
// provider, a field is itself.

import type { FormValues, TargetProposalWire } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Input } from '@/shared/components/ui/input';

import { AssistedField } from './AssistedField';
import {
  type FormAssistChat,
  FormAssistProvider,
  pendingValues,
  useFormAssist,
} from './useFormAssist';

afterEach(cleanup);

const C = '00000000-0000-4000-8000-0000000000c1';

function proposal(
  id: string,
  changes: Record<string, unknown>,
  over: Partial<TargetProposalWire> = {},
): TargetProposalWire {
  return {
    id,
    conversationId: C,
    changes,
    rationale: 'From the screenshot.',
    descriptorVersion: 4,
    seen: Object.fromEntries(Object.keys(changes).map((k) => [k, null])),
    decisions: [],
    status: 'pending',
    createdAt: '2026-10-07T10:00:00.000Z',
    ...over,
  };
}

const P1 = '00000000-0000-4000-8000-0000000000e1';
const P2 = '00000000-0000-4000-8000-0000000000e2';

describe('pendingValues', () => {
  it('keeps the newest undecided value per field', () => {
    const map = pendingValues(
      [
        proposal(
          P1,
          { title: 'Old', description: 'D' },
          {
            decisions: [
              {
                field: 'description',
                outcome: 'dismissed',
                decidedBy: 'ada',
                decidedAt: '2026-10-07T10:01:00.000Z',
              },
            ],
          },
        ),
        proposal(P2, { title: 'New' }),
      ],
      { title: null },
    );
    expect([...map.keys()]).toEqual(['title']);
    expect(map.get('title')).toMatchObject({ proposalId: P2, value: 'New', changedSince: false });
  });

  it('says a field changed since the proposal read it', () => {
    const map = pendingValues([proposal(P1, { title: 'New' })], { title: 'Typed meanwhile' });
    expect(map.get('title')?.changedSince).toBe(true);
  });
  it('compares with only the latest accepted value, by decision time rather than proposal order', () => {
    const accepted = (value: string, at: string, recorded?: string) =>
      proposal(
        value,
        { description: value },
        {
          decisions: [
            {
              field: 'description',
              outcome: 'accepted',
              decidedBy: 'ada',
              decidedAt: at,
              ...(recorded === undefined ? {} : { value: recorded }),
            },
          ],
        },
      );
    const a = accepted('A', '2026-10-07T10:01:00Z');
    const c = accepted('C', '2026-10-07T10:02:00Z', 'Accepted C');
    const b = proposal('B', { description: 'B' }, { seen: { description: null } });
    expect(pendingValues([a, b], { description: 'A' }).get('description')?.changedSince).toBe(
      false,
    );
    expect(pendingValues([a, b], { description: 'Typed' }).get('description')?.changedSince).toBe(
      true,
    );
    expect(
      pendingValues([c, a, b], { description: 'Accepted C' }).get('description')?.changedSince,
    ).toBe(false);
    expect(
      pendingValues([a, c, { ...b, seen: { description: 'Accepted C' } }], {
        description: 'A',
      }).get('description')?.changedSince,
    ).toBe(true);
    expect(pendingValues([a, c, b], { description: 'C' }).get('description')?.changedSince).toBe(
      true,
    );
  });
});

function Harness({
  proposals,
  values,
  apply,
  decide,
}: {
  readonly proposals: TargetProposalWire[];
  readonly values: FormValues;
  readonly apply: (changes: Record<string, unknown>) => void;
  readonly decide: FormAssistChat['decide'];
}) {
  const assist = useFormAssist({ chat: { proposals, decide }, values, apply });
  return (
    <FormAssistProvider value={assist}>
      <AssistedField name="title" label="title">
        <Input
          aria-label="Title"
          defaultValue={typeof values['title'] === 'string' ? values['title'] : ''}
        />
      </AssistedField>
      <AssistedField name="acceptanceCriteria" label="Done when">
        <p>the list editor</p>
      </AssistedField>
    </FormAssistProvider>
  );
}

function DescriptionHarness({
  proposals,
  decide,
}: {
  readonly proposals: TargetProposalWire[];
  readonly decide: FormAssistChat['decide'];
}) {
  const [description, setDescription] = useState('Original');
  const assist = useFormAssist({
    chat: { proposals, decide },
    values: { description },
    apply: (changes) => {
      setDescription(String(changes['description']));
    },
  });
  return (
    <FormAssistProvider value={assist}>
      <AssistedField name="description" label="description">
        <Input
          aria-label="Description"
          value={description}
          onChange={(event) => {
            setDescription(event.target.value);
          }}
        />
      </AssistedField>
    </FormAssistProvider>
  );
}

describe('AssistedField', () => {
  it('shows the suggested value in place, and Accept applies it then decides', async () => {
    const apply = vi.fn();
    const decide = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    render(
      <Harness
        proposals={[
          proposal(
            P1,
            { title: 'Picker repeats the customer', acceptanceCriteria: ['Once'] },
            { seen: { title: null, acceptanceCriteria: [] } },
          ),
        ]}
        values={{ title: null, acceptanceCriteria: [] }}
        apply={apply}
        decide={decide}
      />,
    );
    expect(screen.queryByLabelText('Title')).toBeNull();
    expect(screen.getByText('Picker repeats the customer')).toBeTruthy();
    const [titleField] = screen.getAllByRole('button', { name: 'Show current' });
    if (titleField === undefined) throw new Error('no Show current');
    await user.click(titleField);
    expect(screen.getByLabelText('Title')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Accept the suggested title' }));
    expect(apply).toHaveBeenCalledWith({ title: 'Picker repeats the customer' });
    expect(decide).toHaveBeenCalledWith(P1, 'title', 'accepted', 'Picker repeats the customer');

    await user.click(screen.getByRole('button', { name: 'Accept the suggested Done when' }));
    expect(apply).toHaveBeenLastCalledWith({ acceptanceCriteria: ['Once'] });
  });

  it('accepts A, shows B without warning, then warns about a typed edit and accepts B once', async () => {
    const user = userEvent.setup();
    const decide = vi.fn(() => Promise.resolve());
    const a = proposal(P1, { description: 'Accepted A' }, { seen: { description: 'Original' } });
    const b = proposal(P2, { description: 'Proposed B' }, { seen: { description: 'Original' } });
    const view = render(<DescriptionHarness proposals={[a]} decide={decide} />);
    await user.click(screen.getByRole('button', { name: 'Accept the suggested description' }));
    const acceptedA = {
      ...a,
      decisions: [
        {
          field: 'description',
          outcome: 'accepted' as const,
          value: 'Accepted A',
          decidedBy: 'ada',
          decidedAt: '2026-10-07T10:01:00Z',
        },
      ],
    };
    view.rerender(<DescriptionHarness proposals={[acceptedA, b]} decide={decide} />);
    expect(screen.getByText('Suggested')).toBeTruthy();
    expect(screen.queryByText(/edited this since/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show current' }));
    await user.type(screen.getByLabelText('Description'), ' typed');
    expect(screen.getByText("Suggested · you've edited this since")).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Accept the suggested description' }));
    expect(screen.getByLabelText('Description')).toHaveProperty('value', 'Proposed B');
    expect(decide).toHaveBeenCalledTimes(2);
    expect(decide).toHaveBeenLastCalledWith(P2, 'description', 'accepted', 'Proposed B');
  });

  it('Dismiss decides and applies nothing', async () => {
    const apply = vi.fn();
    const decide = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    render(
      <Harness
        proposals={[proposal(P1, { title: 'X' })]}
        values={{ title: null }}
        apply={apply}
        decide={decide}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Dismiss the suggested title' }));
    expect(decide).toHaveBeenCalledWith(P1, 'title', 'dismissed');
    expect(apply).not.toHaveBeenCalled();
  });

  it('warns about a typed edit and accepts in one click', async () => {
    const apply = vi.fn();
    const decide = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    render(
      <Harness
        proposals={[proposal(P1, { title: 'Theirs' })]}
        values={{ title: 'Mine' }}
        apply={apply}
        decide={decide}
      />,
    );
    expect(screen.getByText("Suggested · you've edited this since")).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Accept the suggested title' }));
    expect(apply).toHaveBeenCalledWith({ title: 'Theirs' });
  });

  it('is the field alone with nothing pending, and outside a provider', () => {
    render(
      <>
        <Harness proposals={[]} values={{ title: 'Mine' }} apply={vi.fn()} decide={vi.fn()} />
        <AssistedField name="title" label="title">
          <p>alone</p>
        </AssistedField>
      </>,
    );
    expect(screen.getByLabelText('Title')).toBeTruthy();
    expect(screen.getByText('alone')).toBeTruthy();
    expect(screen.queryByText(/Suggested/)).toBeNull();
  });
});

// CR-13: Accept stands out (primary), and is marked with its field so a form can jump to it;
// Dismiss and Show current stay ghost.
describe('AssistedField — Accept as primary', () => {
  const PRIMARY = 'bg-primary';
  const GHOST = 'hover:bg-muted';

  it('renders Accept as the primary button, marked with its field', () => {
    render(
      <Harness
        proposals={[proposal(P1, { title: 'X' })]}
        values={{ title: null }}
        apply={vi.fn()}
        decide={vi.fn(() => Promise.resolve())}
      />,
    );
    const accept = screen.getByRole('button', { name: 'Accept the suggested title' });
    expect(accept.className).toContain(PRIMARY);
    expect(accept.dataset['assistAccept']).toBe('title');
    const dismiss = screen.getByRole('button', { name: 'Dismiss the suggested title' });
    const current = screen.getByRole('button', { name: 'Show current' });
    for (const ghost of [dismiss, current]) {
      expect(ghost.className).toContain(GHOST);
      expect(ghost.className).not.toContain(PRIMARY);
      expect(ghost.dataset['assistAccept']).toBeUndefined();
    }
  });

  it('keeps the primary look and marker for one-click Accept after a typed edit', async () => {
    const apply = vi.fn();
    const decide = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    render(
      <Harness
        proposals={[proposal(P1, { title: 'Theirs' })]}
        values={{ title: 'Mine' }}
        apply={apply}
        decide={decide}
      />,
    );
    const accept = screen.getByRole('button', { name: 'Accept the suggested title' });
    expect(accept.textContent).toBe('Accept');
    expect(accept.className).toContain(PRIMARY);
    expect(accept.dataset['assistAccept']).toBe('title');
    await user.click(accept);
    expect(apply).toHaveBeenCalledWith({ title: 'Theirs' });
    expect(decide).toHaveBeenCalledWith(P1, 'title', 'accepted', 'Theirs');
  });

  it('carries no marker without a pending suggestion', () => {
    render(<Harness proposals={[]} values={{ title: 'Mine' }} apply={vi.fn()} decide={vi.fn()} />);
    expect(document.querySelector('[data-assist-accept]')).toBeNull();
  });
});
