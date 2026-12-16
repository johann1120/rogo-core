// @vitest-environment jsdom

// `<Banner>` (02-base-conversation U1): the soft tone surface in two shapes. A box is a bordered,
// rounded block; a strip is a full-width line across a panel — a bottom rule, no radius, small
// text — of the same tone colours. Props pass through, and a host's class adds layout.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Banner } from './banner';

afterEach(cleanup);

function classesOf(testId: string): string[] {
  return (screen.getByTestId(testId).getAttribute('class') ?? '').split(/\s+/);
}

describe('Banner', () => {
  it('is a rounded, bordered box by default', () => {
    render(
      <Banner tone="warning" data-testid="b" role="status">
        Careful
      </Banner>,
    );
    const banner = screen.getByTestId('b');
    expect(banner.textContent).toBe('Careful');
    expect(banner.getAttribute('role')).toBe('status');
    expect(banner.dataset['variant']).toBe('box');
    expect(classesOf('b')).toEqual(
      expect.arrayContaining(['rounded', 'border', 'px-3', 'py-2', 'text-sm', 'bg-warning/10']),
    );
  });

  it('a strip is a full-width line: a bottom rule, no radius, small text, the same tone', () => {
    render(
      <Banner tone="warning" variant="strip" data-testid="s">
        Reconnecting…
      </Banner>,
    );
    const classes = classesOf('s');
    expect(screen.getByTestId('s').dataset['variant']).toBe('strip');
    expect(classes).toEqual(
      expect.arrayContaining([
        'border-b',
        'px-3',
        'py-1.5',
        'text-xs',
        'border-warning/30',
        'bg-warning/10',
        'text-warning',
      ]),
    );
    expect(classes).not.toContain('rounded');
    expect(classes).not.toContain('border');
    expect(classes).not.toContain('text-sm');
  });

  it('each tone carries its own colours', () => {
    render(
      <>
        <Banner tone="destructive" variant="strip" data-testid="d">
          x
        </Banner>
        <Banner tone="success" data-testid="ok">
          y
        </Banner>
      </>,
    );
    expect(classesOf('d')).toEqual(
      expect.arrayContaining(['bg-destructive/10', 'text-destructive']),
    );
    expect(classesOf('ok')).toEqual(expect.arrayContaining(['bg-success/10', 'text-success']));
  });

  it("a host's class adds to it", () => {
    render(
      <Banner tone="info" className="space-y-2" data-testid="h">
        z
      </Banner>,
    );
    expect(classesOf('h')).toEqual(expect.arrayContaining(['space-y-2', 'bg-info/10']));
  });
});
