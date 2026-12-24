// @vitest-environment jsdom
// The developer's deviations (design-levels-adoption 7.3): the design or plan guidance its code
// departs from, what it does instead and why — recorded, never refused. The panel names each one;
// a payload without the field shows no such section.

import { submitFileChangesSchema } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { record } from '../../../../shared/lib/__fixtures__/snapshot';

import { DeveloperPanel } from './DeveloperPanel';

const FILES = [
  {
    filePath: 'apps/api/src/reminders/sender.ts',
    operation: 'modify',
    isTest: false,
    summary: ['The sender retries the provider call.'],
  },
];

const DEVIATION = {
  guidance: "I1's retry: the design retries in the route handler",
  instead: 'The retry runs in the sender, behind the provider port.',
  why: 'The route handler has no idempotency key to retry with.',
};

function panel(payload: unknown) {
  return (
    <DeveloperPanel
      record={record({ activityType: 'developer', outputData: { payload } })}
      changes={undefined}
    />
  );
}

afterEach(cleanup);

describe('DeveloperPanel — deviations from the design', () => {
  it('names each deviation, what the code does instead and why', () => {
    const payload = submitFileChangesSchema.parse({
      summary: ['Reminders retry in the sender.'],
      fileChanges: FILES,
      deviations: [DEVIATION],
    });
    render(panel(payload));
    const section = screen.getByTestId('developer-deviations');
    expect(section.textContent).toContain('Departs from the design');
    expect(section.textContent).toContain(DEVIATION.guidance);
    expect(section.textContent).toContain(`Instead: ${DEVIATION.instead}`);
    expect(section.textContent).toContain(`Why: ${DEVIATION.why}`);
  });

  it('shows no such section for a payload without deviations', () => {
    const payload = submitFileChangesSchema.parse({
      summary: ['Reminders retry in the sender.'],
      fileChanges: FILES,
    });
    render(panel(payload));
    expect(screen.getByTestId('developer-panel')).toBeTruthy();
    expect(screen.queryByTestId('developer-deviations')).toBeNull();
  });
});

describe('DeveloperPanel — a report read from the work tree', () => {
  it('shows a derived report, whose files carry no summary, and an old one alike', () => {
    const derived = submitFileChangesSchema.parse({
      summary: ['Reminders retry in the sender.'],
      reportVersion: 2,
      fileChanges: [
        { filePath: 'apps/api/src/reminders/sender.ts', operation: 'modify', isTest: false },
      ],
    });
    render(panel(derived));
    expect(screen.getByTestId('developer-panel').textContent).toContain('sender.ts');
    cleanup();
    render(panel(submitFileChangesSchema.parse({ summary: ['Old report.'], fileChanges: FILES })));
    expect(screen.getByTestId('developer-panel').textContent).toContain('sender.ts');
  });

  it('lists the work the developer left open, and no such section when there is none', () => {
    const payload = submitFileChangesSchema.parse({
      summary: ['Reminders retry in the sender.'],
      fileChanges: FILES,
      unresolved: ['The provider timeout is still the default.'],
    });
    render(panel(payload));
    expect(screen.getByTestId('developer-unresolved').textContent).toContain(
      'The provider timeout is still the default.',
    );
    cleanup();
    render(panel(submitFileChangesSchema.parse({ summary: ['s'], fileChanges: FILES })));
    expect(screen.queryByTestId('developer-unresolved')).toBeNull();
  });
});
