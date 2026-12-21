import { describe, expect, it } from 'vitest';
import { SITE_DIAGRAM_EVENT } from '../../../src/agent-execution/core/assist/picture-events.js';
import { pictureServer } from '../../../src/agent-execution/core/assist/pictures.js';
import type { ConversationView } from '../../../src/agent-execution/core/ports/Conversations.port.js';

const OPENER = 'site|ada';
const conversation = {
  id: 'conversation-1',
  purpose: 'assist',
  askAccess: 'site',
  sessionKey: 'session-1',
  openedBy: OPENER,
  customerId: 'customer',
} as ConversationView;

function world(fail = false) {
  const emitted: { key: string; name: string; payload: unknown }[] = [];
  let caller: string | null = OPENER;
  const tool = pictureServer(conversation, () => caller, {
    access: () => {
      throw new Error('Site caller rule expected');
    },
    emit: (key, name, payload) => {
      if (fail) return Promise.reject(new Error('store down'));
      emitted.push({ key, name, payload });
      return Promise.resolve();
    },
  }).tools.find((t) => t.name === 'site_draw_diagram');
  if (!tool) throw new Error('Missing tool');
  return {
    emitted,
    draw: (source: string, title = 'How a request moves') =>
      tool.handler({ title, source }, {} as never),
    callAs: (sub: string | null) => {
      caller = sub;
    },
  };
}

const flow = 'flowchart LR\n  A[Request] --> B{Accepted?}\n  B -->|yes| C[Built]';

describe('site_draw_diagram', () => {
  it('emits the checked diagram with the kind its first line names', async () => {
    const w = world();
    await expect(w.draw(flow)).resolves.toEqual({ shown: true, kind: 'flowchart' });
    expect(w.emitted).toEqual([
      {
        key: 'session-1',
        name: SITE_DIAGRAM_EVENT,
        payload: { title: 'How a request moves', kind: 'flowchart', source: flow },
      },
    ]);
  });

  it.each([
    ['%% steps\nsequenceDiagram\n  Ana->>Rogo: Ask', 'sequence'],
    ['stateDiagram-v2\n  [*] --> Open', 'state'],
    ['classDiagram\n  class Card {\n  <<interface>>\n  }', 'class'],
    ['erDiagram\n  CARD ||--o{ RATE : shows', 'er'],
    ['graph TD\n  A --> B', 'flowchart'],
    ['mindmap\n  root((Cards))', 'mindmap'],
    ['gantt\n  title Plan', 'gantt'],
    ['journey\n  title Apply', 'journey'],
    ['timeline\n  2026 : Cards', 'timeline'],
    ['flowchart TD\n  A[Rate<br/>and fees] --> B', 'flowchart'],
  ])('takes %j as %s', async (source, kind) => {
    const w = world();
    await expect(w.draw(source)).resolves.toEqual({ shown: true, kind });
  });

  it.each([
    ['pie\n  "a" : 1', /first line must name the diagram/],
    ['%%{init: {"theme": "dark"}}%%\nflowchart LR\n  A --> B', /%%\{init\} and %%\{config\}/],
    ['flowchart LR\n  A --> B\n  click A callback', /click, href and links/],
    ['flowchart LR\n  A["x"] --> B\n  A --- C[href]', /click, href and links/],
    ['flowchart LR\n  A[javascript:alert(1)] --> B', /click, href and links/],
    ['flowchart LR\n  A[<img src=x onerror=alert(1)>] --> B', /plain text labels/],
    [`flowchart LR\n  A --> B\n%% ${'x'.repeat(20_000)}`, /longer than 20000/],
  ])('refuses %j and says which rule', async (source, rule) => {
    const w = world();
    await expect(w.draw(source)).rejects.toMatchObject({ code: 'INVALID', message: rule });
    expect(w.emitted).toEqual([]);
  });

  it('refuses anyone but the person who opened the conversation', async () => {
    const w = world();
    w.callAs('site|ben');
    await expect(w.draw(flow)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    w.callAs(null);
    await expect(w.draw(flow)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(w.emitted).toEqual([]);
  });

  it('refuses a missing title and answers unavailable when the event cannot be kept', async () => {
    await expect(world().draw(flow, ' ')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(world(true).draw(flow)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
});
