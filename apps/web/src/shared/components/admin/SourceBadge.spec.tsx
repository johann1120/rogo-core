// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { SourceBadge } from './SourceBadge';

afterEach(cleanup);

describe('SourceBadge', () => {
  it('says "set here" and spends the reserved accent when from equals scope', () => {
    render(<SourceBadge from="repository" scope="repository" />);
    const pill = screen.getByText('set here');
    expect(pill.className).toContain('accent');
  });

  it('names the ancestor level in words, muted, when inherited', () => {
    render(<SourceBadge from="global" scope="repository" />);
    const pill = screen.getByText('from global');
    expect(pill.className).not.toContain('accent');
    expect(pill.className).toContain('muted');
  });
});
