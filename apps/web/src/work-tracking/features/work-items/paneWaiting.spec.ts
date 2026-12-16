// @vitest-environment jsdom

// The suggestions a new work item waits on (CR-13): the waiting list keeps the pending fields each
// kind's form declares, in their order, and drops any other; the note says "1 suggestion" or
// "N suggestions" to accept or dismiss; the jump takes the topmost marked Accept in the form's own
// region by document order, whatever order the proposals came in, skips a field no longer waiting,
// scrolls that region alone (never `scrollIntoView`), focuses Accept without a second scroll, never
// clicks, and moves nothing when no target is left.

import { workItemKindSchema } from '@rogo/api-schemas';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { paneDescriptor } from './paneAssist';
import { jumpToFirstWaiting, waitingFields, waitingNote } from './paneWaiting';

describe('waitingFields', () => {
  it.each(workItemKindSchema.options)('keeps every field a %s declares, in order', (kind) => {
    const declared = paneDescriptor(kind).fields.map((field) => field.key);
    const reversed = declared.toReversed();
    expect(waitingFields(reversed, kind)).toEqual(reversed);
  });

  it.each(workItemKindSchema.options)('drops a field a %s does not declare', (kind) => {
    expect(waitingFields(['title', 'notAField', 'description'], kind)).toEqual([
      'title',
      'description',
    ]);
  });

  it('keeps the folded and choice fields of their own kind, and drops another kind’s', () => {
    expect(waitingFields(['outOfScope', 'severity'], 'epic')).toEqual(['outOfScope']);
    expect(waitingFields(['why', 'requestType', 'evidence'], 'request')).toEqual([
      'why',
      'requestType',
    ]);
    expect(waitingFields(['evidence', 'severity', 'category'], 'bug')).toEqual([
      'evidence',
      'severity',
    ]);
    expect(waitingFields(['proposedFix', 'category', 'why'], 'tech_debt')).toEqual([
      'proposedFix',
      'category',
    ]);
    expect(waitingFields(['successMeasure', 'acceptanceCriteria'], 'initiative')).toEqual([
      'successMeasure',
    ]);
  });

  it('is empty with nothing pending', () => {
    expect(waitingFields([], 'bug')).toEqual([]);
  });
});

describe('waitingNote', () => {
  it('is singular for one and plural for more', () => {
    expect(waitingNote(1)).toBe('1 suggestion to accept or dismiss');
    expect(waitingNote(2)).toBe('2 suggestions to accept or dismiss');
    expect(waitingNote(11)).toBe('11 suggestions to accept or dismiss');
  });

  it('is plural for zero, which the footer never shows', () => {
    expect(waitingNote(0)).toBe('0 suggestions to accept or dismiss');
  });
});

// ── the jump ────────────────────────────────────────────────────────────────

// A scroll region 300px tall holding 1000px of fields, scrolled to `scrollTop`, each field at the
// given offset from the region's content top.
function region(fields: readonly { key: string; at: number }[], scrollTop = 0) {
  const root = document.createElement('div');
  root.dataset['slot'] = 'pane-form';
  Object.defineProperty(root, 'clientHeight', { value: 300 });
  Object.defineProperty(root, 'scrollHeight', { value: 1000 });
  Object.defineProperty(root, 'scrollTop', { value: scrollTop });
  root.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 100, width: 600, height: 300 });
  const scrollTo = vi.fn();
  root.scrollTo = scrollTo;
  const accepts = new Map<string, HTMLButtonElement>();
  for (const { key, at } of fields) {
    const field = document.createElement('div');
    field.dataset['slot'] = 'assisted-field';
    field.dataset['field'] = key;
    // Viewport position: the region's top, plus the offset, less what is scrolled away.
    const top = 100 + at - root.scrollTop;
    field.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: top, width: 600, height: 60 });
    const accept = document.createElement('button');
    accept.type = 'button';
    accept.textContent = 'Accept';
    accept.dataset['assistAccept'] = key;
    accept.getBoundingClientRect = () =>
      DOMRect.fromRect({ x: 0, y: top + 40, width: 60, height: 20 });
    accept.scrollIntoView = intoView;
    accept.addEventListener('click', clicked);
    field.append(accept);
    root.append(field);
    accepts.set(key, accept);
  }
  document.body.append(root);
  return { root, scrollTo, accepts };
}

const clicked = vi.fn();
const intoView = vi.fn();

afterEach(() => {
  document.body.replaceChildren();
  clicked.mockClear();
  intoView.mockClear();
});

describe('jumpToFirstWaiting', () => {
  it('takes the topmost waiting Accept by document order, not by proposal order', () => {
    const { root, scrollTo, accepts } = region([
      { key: 'title', at: 0 },
      { key: 'description', at: 400 },
      { key: 'evidence', at: 800 },
    ]);
    // Proposed bottom-first.
    expect(jumpToFirstWaiting(root, ['evidence', 'description'])).toBe(true);
    expect(document.activeElement).toBe(accepts.get('description'));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ top: 400 - 16 });
  });

  it('scrolls the region alone, focuses without a second scroll, and clicks nothing', () => {
    const { root, scrollTo, accepts } = region([{ key: 'title', at: 500 }]);
    const accept = accepts.get('title');
    if (accept === undefined) throw new Error('no Accept');
    const focus = vi.spyOn(accept, 'focus');
    const pageScroll = vi.fn();
    vi.stubGlobal('scrollTo', pageScroll);
    try {
      expect(jumpToFirstWaiting(root, ['title'])).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(scrollTo).toHaveBeenCalledWith({ top: 484 });
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(intoView).not.toHaveBeenCalled();
    expect(pageScroll).not.toHaveBeenCalled();
    expect(clicked).not.toHaveBeenCalled();
  });

  it('measures from where the region is already scrolled to', () => {
    const { root, scrollTo } = region([{ key: 'title', at: 600 }], 200);
    jumpToFirstWaiting(root, ['title']);
    expect(scrollTo).toHaveBeenCalledWith({ top: 584 });
  });

  it('clamps the scroll to the region’s range', () => {
    const top = region([{ key: 'title', at: 4 }]);
    jumpToFirstWaiting(top.root, ['title']);
    expect(top.scrollTo).toHaveBeenCalledWith({ top: 0 });
    document.body.replaceChildren();

    const bottom = region([{ key: 'evidence', at: 950 }]);
    jumpToFirstWaiting(bottom.root, ['evidence']);
    // 1000 of content in 300 of region: 700 at most.
    expect(bottom.scrollTo).toHaveBeenCalledWith({ top: 700 });
  });

  it('skips a field that is no longer waiting for the next one', () => {
    const { root, accepts } = region([
      { key: 'title', at: 0 },
      { key: 'description', at: 400 },
    ]);
    // The title was settled meanwhile.
    expect(jumpToFirstWaiting(root, ['description'])).toBe(true);
    expect(document.activeElement).toBe(accepts.get('description'));
  });

  it('skips an Accept that vanished from the form', () => {
    const { root, accepts } = region([
      { key: 'title', at: 0 },
      { key: 'description', at: 400 },
    ]);
    accepts.get('title')?.closest('[data-slot="assisted-field"]')?.remove();
    expect(jumpToFirstWaiting(root, ['title', 'description'])).toBe(true);
    expect(document.activeElement).toBe(accepts.get('description'));
  });

  it('moves nothing and returns false when no target is left', () => {
    const { root, scrollTo } = region([{ key: 'title', at: 400 }]);
    const before = document.createElement('button');
    document.body.append(before);
    before.focus();
    expect(jumpToFirstWaiting(root, ['description'])).toBe(false);
    expect(jumpToFirstWaiting(root, [])).toBe(false);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(before);
    expect(clicked).not.toHaveBeenCalled();
  });

  it('never takes an Accept outside the region it was given', () => {
    const { root, accepts } = region([{ key: 'description', at: 400 }]);
    // Another AssistedField elsewhere on the page, earlier in the document.
    const elsewhere = document.createElement('button');
    elsewhere.dataset['assistAccept'] = 'title';
    document.body.prepend(elsewhere);
    expect(jumpToFirstWaiting(root, ['title', 'description'])).toBe(true);
    expect(document.activeElement).toBe(accepts.get('description'));
  });
});
