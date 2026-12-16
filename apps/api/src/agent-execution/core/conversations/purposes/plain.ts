// `plain` (_plans/mvp-rework/02-base-conversation.md, "Ports, adapters, wiring"): the purpose of a
// session key no purpose claims — until 03, intake's and the run conversations' keys. Words in,
// words out: the message is the turn, nothing is added, and it never re-opens a parked session
// (the base answers `parked` and notes that the conversation re-opens from its own page). It has
// no record, so `find` answers null; the base gives a key that fell to it a view of its own. The
// room's join rule is its only gate, as today, so any sender the room let in may write.

import {
  ANY_KEY_PREFIX,
  type ConversationPurpose,
  PLAIN_PURPOSE_ID,
} from '../../ports/ConversationPurposes.port.js';

export const plainPurpose: ConversationPurpose = {
  id: PLAIN_PURPOSE_ID,
  keyPrefix: ANY_KEY_PREFIX,
  find: () => Promise.resolve(null),
  access: { open: 'any', read: 'any', write: 'any', join: 'any', others: null },
  turnText: (_conv, input) => Promise.resolve(input.text),
};
