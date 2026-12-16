import { render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { emptyDraft, type WorkItemDraft } from './draft';
import { PaneText } from './PaneText';
import type { PaneField } from './paneModel';

function Form() {
  const [draft, setDraft] = useState(() =>
    emptyDraft('bug', {
      clientId: 'client',
      customerId: 'customer',
      reporter: 'person',
      projectIds: [],
    }),
  );
  const ids = Object.fromEntries(Object.keys(draft).map((key) => [key, `field-${key}`])) as Record<
    PaneField,
    string
  >;
  return (
    <div className="h-screen overflow-auto p-6">
      <PaneText
        draft={draft}
        patch={(patch: Partial<WorkItemDraft>) => {
          setDraft((was) => ({ ...was, ...patch }));
        }}
        ids={ids}
        errors={new Map()}
      />
    </div>
  );
}

it('keeps the folded-field button in place until its click opens and focuses the field', async () => {
  await page.viewport(1280, 720);
  render(<Form />);
  await userEvent.fill(
    screen.getByLabelText('What should happen'),
    'Every fact reaches the audit record once.',
  );
  const button = screen.getByRole('button', { name: 'Proposed fix' });
  let down: number | undefined;
  let up: number | undefined;
  const onDown = () => {
    down = button.getBoundingClientRect().top;
  };
  const onUp = () => {
    up = button.getBoundingClientRect().top;
  };
  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('mouseup', onUp, true);
  try {
    await userEvent.click(button);
  } finally {
    document.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('mouseup', onUp, true);
  }
  expect(down).toBeDefined();
  expect(up).toBeCloseTo(down ?? 0, 0);
  expect(document.activeElement).toBe(screen.getByLabelText('Proposed fix'));
});
