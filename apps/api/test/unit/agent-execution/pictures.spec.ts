import { expect, it, vi } from 'vitest';
import {
  pictureServer,
  picturesGuidance,
} from '../../../src/agent-execution/core/assist/pictures.js';
import type { IConversationAccess } from '../../../src/agent-execution/core/ports/ConversationAccess.port.js';
import type { ConversationView } from '../../../src/agent-execution/core/ports/Conversations.port.js';
import type { Attachments } from '../../../src/work-tracking/core/ports/Attachments.port.js';

const small = ['site_show_comparison', 'site_draw_diagram'];
const full = ['site_show_image', 'site_show_comparison', 'site_show_mockup', 'site_draw_diagram'];
const diagram = { title: 'Flow', source: 'flowchart LR\n A --> B' };
const mockup = {
  title: 'Export',
  html: '<!doctype html><html><head></head><body><section data-mockup="before">Old</section><section data-mockup="after">New</section></body></html>',
};
const image = { path: 'image.png', label: 'Preview' };
function harness(over: Partial<ConversationView> = {}) {
  const conversation: ConversationView = {
    purpose: 'assist',
    type: 'work_item',
    ref: {},
    sessionKey: 'session',
    id: 'conversation',
    openedBy: 'opener',
    live: true,
    state: 'open',
    customerId: 'customer',
    ...over,
  };
  const canWrite = vi.fn<IConversationAccess['canWrite']>().mockResolvedValue({ ok: true });
  const emit = vi.fn<() => Promise<void>>(() => Promise.resolve());
  const link = vi.fn<Attachments['link']>(() => Promise.resolve());
  const unlink = vi.fn<Attachments['unlink']>(() => Promise.resolve());
  const upload = vi.fn<Attachments['upload']>().mockResolvedValue({ id: 'file' } as never);
  let caller: string | null = 'opener';
  const { tools } = pictureServer(conversation, () => caller, {
    access: () => ({ canWrite }),
    emit,
    attachments: () => ({ upload, link, unlink }),
    images: () => ({ read: () => Promise.resolve(Buffer.from('image')) }),
  });
  const call = (name: string, raw: Record<string, unknown>) => {
    const tool = tools.find((t) => t.name === name);
    if (!tool) throw new Error('Missing picture tool');
    return tool.handler(raw, {} as never);
  };
  return {
    emit,
    link,
    unlink,
    upload,
    canWrite,
    call,
    as: (sub: string | null) => {
      caller = sub;
    },
    names: tools.map((t) => t.name),
    text: tools.map((t) => t.description).join(' '),
  };
}
it('offers only supported tools and follow-ups', () => {
  const site = harness({ askAccess: 'site' });
  expect(site.names).toEqual(full);
  expect(site.text).toContain('site_file_attach');
  for (const askAccess of ['full', 'confined'] as const) {
    const ask = harness({ askAccess });
    expect(ask.names).toEqual(full);
    expect(ask.text).not.toMatch(/site_file_attach|download/);
    expect(harness({ askAccess, customerId: null }).names).toEqual(small);
  }
  for (const type of ['work_item', 'form'])
    expect(harness({ purpose: 'target_chat', type }).names).toEqual(small);
  expect(harness({ purpose: 'target_chat', type: 'merge_conflict' }).names).toEqual([]);
  expect(harness({ purpose: 'cr_step' }).names).toEqual([]);
  expect(picturesGuidance([])).toBe('');
  expect(picturesGuidance(small)).toMatch(/solution architecture.*site_draw_diagram/);
  expect(picturesGuidance(small)).not.toMatch(/site_show_image|site_show_mockup/);
  expect(picturesGuidance(full)).toContain('read the real screen in the code');
});
it('checks the current writer again before every call', async () => {
  const w = harness();
  w.as('writer');
  await w.call('site_draw_diagram', diagram);
  await w.call('site_show_mockup', mockup);
  expect(w.canWrite).toHaveBeenCalledWith({ kind: 'person', sub: 'writer' }, 'conversation');
  expect(w.upload).toHaveBeenCalledWith(
    { kind: 'person', sub: 'writer' },
    expect.objectContaining({ customerId: 'customer' }),
  );
  w.canWrite.mockResolvedValue({ ok: false, code: 'FORBIDDEN', says: 'Revoked' });
  for (const name of full)
    await expect(w.call(name, {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(w.canWrite).toHaveBeenCalledTimes(6);
  expect(w.upload).toHaveBeenCalledTimes(1);
  expect(w.emit).toHaveBeenCalledTimes(2);
});
it('refuses absent senders, non-people and other writers in opener-only chats', async () => {
  const w = harness();
  for (const sub of [null, 'system:op', 'step:42', 'via:x:y']) {
    w.as(sub);
    await expect(w.call('site_draw_diagram', diagram)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }
  expect(w.emit).not.toHaveBeenCalled();
  for (const other of [harness({ purpose: 'target_chat' }), harness({ askAccess: 'site' })]) {
    other.as('writer');
    await expect(other.call('site_draw_diagram', diagram)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(other.emit).not.toHaveBeenCalled();
  }
});
it.each([
  ['site_show_image', image],
  ['site_show_mockup', mockup],
] as const)('unlinks %s from the Ask after an event failure', async (name, input) => {
  const w = harness();
  w.emit.mockRejectedValue(new Error('store down'));
  await expect(w.call(name, input)).rejects.toThrow();
  const owner = { kind: 'ask_conversation', id: 'conversation' };
  expect(w.link).toHaveBeenCalledWith('customer', owner, ['file']);
  expect(w.unlink).toHaveBeenCalledWith(owner, ['file']);
});
it('keeps the original site image owner and rolls back a failed emit', async () => {
  const w = harness({ askAccess: 'site' });
  w.emit.mockRejectedValue(new Error('store down'));
  await expect(w.call('site_show_image', image)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(w.unlink).toHaveBeenCalledWith({ kind: 'site_conversation', id: 'conversation' }, [
    'file',
  ]);
});
