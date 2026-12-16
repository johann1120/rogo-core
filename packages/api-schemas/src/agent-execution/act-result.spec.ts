import { describe, expect, it } from 'vitest';
import { ASK_STARTER_PROMPTS, expandAskStarter, reversibleActResultSchema } from './act-result.js';
import { sessionEventSchema } from './session-event.js';

describe('shared conversation action wire', () => {
  it('requires a concrete inverse for a reversible result', () => {
    expect(reversibleActResultSchema.safeParse({ result: 'done' }).success).toBe(false);
    expect(
      reversibleActResultSchema.parse({
        result: { id: 'note' },
        undo: { tool: 'note_delete', args: { baseVersion: 2 } },
        preview: { before: 'before', after: 'after' },
      }),
    ).toMatchObject({ undo: { args: { baseVersion: 2 } } });
  });
  it('persists action and inverse history as a system event', () => {
    expect(
      sessionEventSchema.parse({
        id: 'event',
        seq: 1,
        ticketId: 'conversation',
        turnId: 'turn',
        ts: new Date().toISOString(),
        actor: 'system',
        kind: 'act.completed',
        refId: 'undo:original',
        toolset: 'rogo-work',
        tool: 'rename',
        summary: 'Undid rename',
        undoOf: 'original',
      }),
    ).toMatchObject({ undoOf: 'original' });
  });
  it('registers unique reusable prompts and expands every slash command', () => {
    expect(new Set(ASK_STARTER_PROMPTS.map((prompt) => prompt.id)).size).toBe(4);
    for (const prompt of ASK_STARTER_PROMPTS) {
      expect(expandAskStarter(`/${prompt.id}`)).toBe(prompt.prompt);
      expect(expandAskStarter(`/${prompt.id}\nExtra detail`)).toBe(
        `${prompt.prompt}\n\nExtra detail`,
      );
    }
  });
  it('preserves unknown slash text and prefixes that do not name a saved prompt', () => {
    expect(expandAskStarter('/unknown words')).toBe('/unknown words');
    expect(expandAskStarter('/summariseMore')).toBe('/summariseMore');
  });
});
