import { describe, expect, it, vi } from 'vitest';

import {
  headlessRunActor,
  type PersonViaModelActor,
  person,
  type SystemActor,
  type ToolCaller,
} from '../../../src/shared/core/domain/actor.js';
import {
  authorOf,
  customerOfCaller,
  customerOfSubject,
  inConversation,
  inEditor,
  recordedAs,
  systemNameOf,
} from '../../../src/shared/core/domain/tool-caller.js';

const chat: PersonViaModelActor = {
  kind: 'person_via_model',
  way: 'conversation',
  sub: 'ada',
  conversationId: 'c1',
  model: 'm',
  customerId: 'acme',
};
const editor: PersonViaModelActor = {
  kind: 'person_via_model',
  way: 'editor',
  sub: 'ada',
  client: 'claude_code',
};
const viaRun: PersonViaModelActor = {
  kind: 'person_via_model',
  way: 'run',
  sub: 'ada',
  runId: 'r1',
};
const system: SystemActor = { kind: 'system', systemId: 's1', name: 'Bot', customerId: 'acme' };
const step = headlessRunActor('r1', 'acme');
const rebuilt: SystemActor = { ...system, name: 's1', customerId: null };
const byPerson = { kind: 'person', sub: 'ada' };

describe('who calls a Rogo tool', () => {
  it.each<[string, ToolCaller, string | null, unknown, unknown, string | undefined, string]>([
    ['a chat', chat, 'acme', person('ada'), byPerson, undefined, 'conversation'],
    ['an editor', editor, null, person('ada'), byPerson, undefined, 'editor'],
    ['the approver of a step’s act', viaRun, null, person('ada'), byPerson, undefined, 'neither'],
    ['a System', system, 'acme', system, { kind: 'system', id: 's1' }, 'Bot', 'neither'],
    ['a step', step, 'acme', step, { kind: 'system', id: 'run:r1' }, 'A Rogo step', 'neither'],
    [
      'a System rebuilt from its id',
      rebuilt,
      null,
      rebuilt,
      { kind: 'system', id: 's1' },
      undefined,
      'neither',
    ],
  ])('%s', (_who, caller, customer, recorded, author, name, where) => {
    expect(customerOfCaller(caller)).toBe(customer);
    expect(recordedAs(caller)).toEqual(recorded);
    expect(authorOf(caller)).toEqual(author);
    expect(systemNameOf(caller)).toBe(name);
    expect(inConversation(caller)).toBe(where === 'conversation');
    expect(inEditor(caller)).toBe(where === 'editor');
  });

  it('a System is held to its own customer; a person to the subject’s', async () => {
    const read = vi.fn(() => Promise.resolve('globex'));
    expect(await customerOfSubject(system, read)).toBe('acme');
    expect(await customerOfSubject(rebuilt, read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(await customerOfSubject(chat, read)).toBe('globex');
  });
});
