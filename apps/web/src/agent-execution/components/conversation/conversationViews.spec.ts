// The conversation-view registry (conversation-windows 3.1): a purpose registers its one view, a
// lookup finds it, an unregistered purpose has none (the base view renders it) and takes the base's
// title, and a second registration of a purpose replaces the first.

import type { ConversationViewWire } from '@rogo/api-schemas';
import { afterEach, describe, expect, it } from 'vitest';

import {
  BASE_TITLE,
  type ConversationViewRegistration,
  conversationTitle,
  conversationViewOf,
  registerConversationView,
} from './conversationViews';

const conversation = (purpose: string): ConversationViewWire => ({
  id: 'c1',
  purpose,
  type: null,
  ref: { changeRequestId: 'cr_1' },
  customerId: null,
  openedBy: null,
  state: 'open',
  sessionKey: 'k1',
  live: true,
});

const view = (name: string): ConversationViewRegistration => ({
  View: () => null,
  title: (c) => `${name} ${c.id}`,
  tools: 'level',
});

const undos: (() => void)[] = [];
afterEach(() => {
  for (const undo of undos.splice(0)) undo();
});

describe('conversationViews', () => {
  it('registers a purpose’s view and finds it again', () => {
    const registration = view('Spec chat');
    undos.push(registerConversationView('spec_purpose', registration));
    expect(conversationViewOf('spec_purpose')).toBe(registration);
    expect(conversationTitle(conversation('spec_purpose'))).toBe('Spec chat c1');
  });

  it('has nothing for an unregistered purpose, which takes the base title', () => {
    expect(conversationViewOf('spec_unregistered')).toBeUndefined();
    expect(conversationTitle(conversation('spec_unregistered'))).toBe(BASE_TITLE);
  });

  it('a second registration replaces the first; undoing the first leaves the second', () => {
    const first = view('First');
    const second = view('Second');
    const undoFirst = registerConversationView('spec_twice', first);
    undos.push(registerConversationView('spec_twice', second));
    expect(conversationViewOf('spec_twice')).toBe(second);
    undoFirst();
    expect(conversationViewOf('spec_twice')).toBe(second);
  });

  it('undoing a registration takes it away', () => {
    const undo = registerConversationView('spec_gone', view('Gone'));
    undo();
    expect(conversationViewOf('spec_gone')).toBeUndefined();
  });
});
