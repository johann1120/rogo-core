// @vitest-environment jsdom
// The touch chips: a work item chip targets; a dashed change request chip
// declared; a filled one changed files, with their count, amber when not
// declared; a change request chip carries its state's mark; each says itself
// in words; work the refs do not name is left out.

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  CR,
  inFlightAreas,
  uid,
  WI,
} from '@/dispatch/features/in-flight/__fixtures__/inFlightView';

import { AreaTouches } from './AreaTouches';

afterEach(cleanup);

const { workItems, changeRequests } = inFlightAreas();

function chips(touches: Parameters<typeof AreaTouches>[0]['touches']) {
  const { container } = render(
    <AreaTouches touches={touches} workItems={workItems} changeRequests={changeRequests} />,
  );
  return [...container.querySelectorAll<HTMLElement>('[data-slot="area-touch"]')];
}

describe('AreaTouches', () => {
  it('draws each way of touching an area as its own chip', () => {
    const [target, declared, changed, undeclared] = chips([
      { kind: 'work_item', id: WI.E7, how: 'targets' },
      { kind: 'change_request', id: CR[43], how: 'declared' },
      { kind: 'change_request', id: CR[41], how: 'changed', files: 12, undeclared: false },
      { kind: 'change_request', id: CR[41], how: 'changed', files: 2, undeclared: true },
    ]);
    expect(target?.dataset['touch']).toBe('targets');
    expect(target?.textContent).toContain('E-7 Evidence events from the pipeline: targets it');
    expect(declared?.className).toContain('border-dashed');
    expect(declared?.textContent).toContain('declared it; nothing committed here yet');
    expect(changed?.className).toContain('bg-muted');
    expect(changed?.textContent).toContain('changed 12 files here');
    expect(undeclared?.className).toContain('bg-warning/10');
    expect(undeclared?.className).toContain('text-warning');
    expect(undeclared?.textContent).toContain('without declaring it');
  });

  // _plans/mvp-rework/10-cr-orchestration.md, "Designed areas": where a detailed design lands is a
  // touch of its own, dashed like a declaration, saying so in words.
  it('draws where a detailed design lands as a dashed chip of its own', () => {
    const [designed] = chips([{ kind: 'change_request', id: CR[43], how: 'designed' }]);
    expect(designed?.dataset['touch']).toBe('designed');
    expect(designed?.className).toContain('border-dashed');
    expect(designed?.textContent).toContain(
      'its detailed design lands here; nothing committed here yet',
    );
  });

  it('marks a change request chip with its state', () => {
    const [stuck, moving] = chips([
      { kind: 'change_request', id: CR[43], how: 'declared' },
      { kind: 'change_request', id: CR[41], how: 'changed', files: 1, undeclared: false },
    ]);
    expect(stuck?.querySelector<HTMLElement>('[data-slot="state-mark"]')?.dataset['state']).toBe(
      'stuck',
    );
    expect(moving?.querySelector<HTMLElement>('[data-slot="state-mark"]')?.dataset['state']).toBe(
      'moving',
    );
  });

  it('leaves out work the refs do not name', () => {
    expect(
      chips([
        { kind: 'work_item', id: uid(999), how: 'targets' },
        { kind: 'change_request', id: uid(998), how: 'declared' },
      ]),
    ).toEqual([]);
  });
});
