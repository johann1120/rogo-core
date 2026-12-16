// @vitest-environment jsdom
// The analyst's verdict when it is not proceed: the headline, then its
// `reason` — the summary as the line, the rest folded
// (_plans/reason-lists-headline-first.md). A plain verdict object.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { expectFolded } from '@/shared/lib/__fixtures__/brief';

import { VerdictBanner } from './VerdictBanner';

afterEach(cleanup);

describe('VerdictBanner', () => {
  it('says nothing for a proceed verdict', () => {
    const { container } = render(
      <VerdictBanner
        verdict={{ outcome: 'proceed', reason: ['It is ready.'] }}
        changeRequestCount={1}
        duplicateChangeRequest={null}
      />,
    );
    expect(container.innerHTML).toBe('');
  });

  it('shows the headline, then the reason’s summary with the rest folded', () => {
    render(
      <VerdictBanner
        verdict={{
          outcome: 'defer',
          reason: ['The billing rewrite replaces this screen.', 'It lands next quarter.'],
        }}
        changeRequestCount={0}
        duplicateChangeRequest={null}
      />,
    );
    expect(screen.getByText('The analyst recommends not doing this now')).toBeTruthy();
    expectFolded('The billing rewrite replaces this screen.', ['It lands next quarter.']);
  });

  // _plans/intake-reruns-and-ask-about-intake.md 3.6: the shape is the person's.
  it('reads a needs_epic verdict as the analyst’s suggestion', () => {
    render(
      <VerdictBanner
        verdict={{ outcome: 'needs_epic', reason: ['It spans two repositories.'] }}
        changeRequestCount={3}
        duplicateChangeRequest={null}
      />,
    );
    expect(screen.getByText('The analyst suggests an Epic (3 change requests)')).toBeTruthy();
  });
});
