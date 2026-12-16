import { describe, expect, it } from 'vitest';

import { parseWireframeFence, wireframeFenceErrors } from './wireframe-fence.js';

const VIEW = {
  title: 'Model uses intro behind help',
  why: 'The intro moves into a popover.',
  surface: 'Admin › Model uses',
  before: [
    {
      label: 'Header',
      layout: 'column',
      change: 'changed',
      items: [
        { label: 'Model uses', type: 'heading', change: 'unchanged' },
        { label: 'The model each place that calls one…', type: 'text', change: 'moved' },
      ],
    },
  ],
  after: [
    {
      label: 'Header',
      layout: 'row',
      change: 'changed',
      items: [
        { label: 'Model uses', type: 'heading', change: 'unchanged' },
        { label: '?', type: 'icon', change: 'added', note: 'opens the intro as a popover' },
      ],
    },
  ],
};

const fenced = (body: string) => ['Intro', '', '```wireframe', body, '```', '', 'After'].join('\n');

describe('parseWireframeFence', () => {
  it('reads a view, with kind filled in when left out', () => {
    const result = parseWireframeFence(JSON.stringify(VIEW));
    expect(result.ok && result.view.kind).toBe('wireframe');
  });

  it('says what is wrong: not JSON, or off the schema', () => {
    expect(parseWireframeFence('Model uses (?)')).toEqual({
      ok: false,
      error: 'its body is not JSON',
    });
    const result = parseWireframeFence(JSON.stringify({ ...VIEW, after: [] }));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain('after');
  });
});

describe('wireframeFenceErrors', () => {
  it('passes a text whose fences all draw, and ignores other fences', () => {
    expect(wireframeFenceErrors(fenced(JSON.stringify(VIEW, null, 2)))).toEqual([]);
    expect(wireframeFenceErrors('```\nnot json\n```')).toEqual([]);
  });

  it('names each fence that does not draw', () => {
    const text = `${fenced(JSON.stringify(VIEW))}\n${fenced('{')}\n\`\`\`wireframe\n{}`;
    const errors = wireframeFenceErrors(text);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatch(/^wireframe 2: its body is not JSON/);
    expect(errors[1]).toBe('wireframe 3: it is never closed');
  });
});
