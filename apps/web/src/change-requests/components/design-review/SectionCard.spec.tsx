// @vitest-environment jsdom

// Two behaviours carry real logic here: the revision-≥2 collapse rule (req
// §19) and the note requirement on the three non-accept verbs (req §§20, 23).

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RedlineSection } from './reviewTypes';
import { SectionCard } from './SectionCard';

afterEach(cleanup);

const SECTION: RedlineSection = {
  id: 'design#approach',
  doc: 'design.md',
  title: 'Approach',
  blocks: [{ kind: 'prose', spans: [{ op: 'equal', text: 'Poll hourly.' }] }],
  contentHash: 'hash',
  changed: false,
  status: 'unchanged',
};

const noop = (): void => {
  // not exercised in this case
};

describe('SectionCard collapse rule', () => {
  it('opens everything on the first revision', () => {
    render(
      <SectionCard
        section={SECTION}
        disposition={null}
        hasPriorRevision={false}
        onSet={noop}
        onClear={noop}
      />,
    );
    expect(screen.getByTestId('redline')).toBeDefined();
    expect(screen.queryByTestId('section-toggle')).toBeNull();
  });

  it('collapses an unchanged section on a re-review, and can be opened', () => {
    render(
      <SectionCard
        section={SECTION}
        disposition={null}
        hasPriorRevision
        onSet={noop}
        onClear={noop}
      />,
    );
    expect(screen.queryByTestId('redline')).toBeNull();
    fireEvent.click(screen.getByTestId('section-toggle'));
    expect(screen.getByTestId('redline')).toBeDefined();
  });

  it('keeps a changed section open on a re-review and badges it', () => {
    render(
      <SectionCard
        section={{ ...SECTION, changed: true, status: 'modified' }}
        disposition={null}
        hasPriorRevision
        onSet={noop}
        onClear={noop}
      />,
    );
    expect(screen.getByTestId('redline')).toBeDefined();
    expect(screen.getByText('modified')).toBeDefined();
  });
});

describe('SectionCard dispositions', () => {
  it('accepts in one click, with no note', () => {
    const onSet = vi.fn();
    render(
      <SectionCard
        section={SECTION}
        disposition={null}
        hasPriorRevision={false}
        onSet={onSet}
        onClear={noop}
      />,
    );
    fireEvent.click(screen.getByTestId('disposition-accept'));
    expect(onSet).toHaveBeenCalledWith('accept', '');
  });

  it('will not record a flag without a note', () => {
    const onSet = vi.fn();
    render(
      <SectionCard
        section={SECTION}
        disposition={null}
        hasPriorRevision={false}
        onSet={onSet}
        onClear={noop}
      />,
    );
    fireEvent.click(screen.getByTestId('disposition-flag'));
    expect(screen.getByTestId('disposition-save')).toHaveProperty('disabled', true);
    expect(onSet).not.toHaveBeenCalled();
  });

  it('records the note the revise verdict will carry', () => {
    const onSet = vi.fn();
    render(
      <SectionCard
        section={SECTION}
        disposition={null}
        hasPriorRevision={false}
        onSet={onSet}
        onClear={noop}
      />,
    );
    fireEvent.click(screen.getByTestId('disposition-edit'));
    fireEvent.change(screen.getByLabelText('edit note'), {
      target: { value: '  name the retry budget  ' },
    });
    fireEvent.click(screen.getByTestId('disposition-save'));
    expect(onSet).toHaveBeenCalledWith('edit', 'name the retry budget');
  });
});
