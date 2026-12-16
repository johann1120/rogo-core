// @vitest-environment jsdom
// `Summary` is a `<p>` unless a list rides inside it: a `<ul>` or a
// `<details>` inside a `<p>` is invalid HTML (the browser closes the
// paragraph early). Moved here from the `Facts` spec when `Facts` moved to
// `components/ui` (_plans/reason-lists-headline-first.md).

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Brief } from '@/shared/components/ui/brief';
import { Facts } from '@/shared/components/ui/facts';

import { record } from '../../../shared/lib/__fixtures__/snapshot';
import { deriveStepState } from '../../lib/stepState';
import { StepMetaLine, Summary } from './stepPanelKit';

afterEach(cleanup);

describe('StepMetaLine attempt line', () => {
  it.each([
    1, 2,
  ])('shows the duration and prints the attempt only above 1: attempt %i', (attemptNumber) => {
    const run = record({ attemptNumber });
    render(
      <StepMetaLine
        activityType="design"
        agent={undefined}
        record={run}
        state={deriveStepState(run, false)}
      />,
    );
    const duration = screen.getByText('1m');
    if (attemptNumber === 1) {
      expect(screen.queryByText(/attempt/)).toBeNull();
    } else {
      expect(screen.getByText('attempt 2').parentElement).toBe(duration.parentElement);
    }
  });
});

describe('Summary with a list inside', () => {
  it('stays a paragraph for text', () => {
    const { container } = render(<Summary>Just a sentence.</Summary>);
    expect(container.firstElementChild?.tagName).toBe('P');
  });

  it('becomes a div when a Facts list is a direct child — a <ul> inside a <p> is invalid HTML', () => {
    const { container } = render(
      <Summary>
        Two things: <Facts items={['One.', 'Two.']} />
      </Summary>,
    );
    const root = container.firstElementChild;
    expect(root?.tagName).toBe('DIV');
    expect(root?.className).toContain('text-sm');
    expect(root?.querySelector('ul')).not.toBeNull();
  });

  it('becomes a div when a Brief is a direct child — a <details> inside a <p> is invalid HTML', () => {
    const { container } = render(
      <Summary tone="rationale">
        <Brief items={['The summary.', 'A fact.']} />
      </Summary>,
    );
    const root = container.firstElementChild;
    expect(root?.tagName).toBe('DIV');
    expect(root?.className).toContain('text-muted-foreground');
    expect(root?.querySelector('details')).not.toBeNull();
  });
});
