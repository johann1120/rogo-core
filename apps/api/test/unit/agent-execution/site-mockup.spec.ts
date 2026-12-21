import { describe, expect, it } from 'vitest';
import { SITE_MOCKUP_EVENT } from '../../../src/agent-execution/core/assist/picture-events.js';
import { pictureServer } from '../../../src/agent-execution/core/assist/pictures.js';
import type { ConversationView } from '../../../src/agent-execution/core/ports/Conversations.port.js';
import { AttachmentRefusedError } from '../../../src/work-tracking/core/ports/Attachments.port.js';

const OPENER = 'site|ada';
const CUSTOMER = '00000000-0000-4000-8000-000000000001';
const conversation = {
  id: 'conversation-1',
  purpose: 'assist',
  askAccess: 'site',
  sessionKey: 'session-1',
  openedBy: OPENER,
  customerId: CUSTOMER,
} as ConversationView;

const page = (
  body = '<section data-mockup="before">Old</section><section data-mockup="after">New</section>',
) => `<!doctype html><html><head></head><body>${body}</body></html>`;

function world(options: { failEmit?: boolean; refuse?: boolean } = {}) {
  const uploads: { filename: string; contentType: string; content: string }[] = [];
  const links: { owner: unknown; ids: readonly string[] }[] = [];
  const unlinks: { owner: unknown; ids: readonly string[] }[] = [];
  const emitted: { key: string; name: string; payload: unknown }[] = [];
  let caller: string | null = OPENER;
  const tool = pictureServer(conversation, () => caller, {
    access: () => {
      throw new Error('Site caller rule expected');
    },
    emit: (key, name, payload) => {
      if (options.failEmit) return Promise.reject(new Error('store down'));
      emitted.push({ key, name, payload });
      return Promise.resolve();
    },
    attachments: () => ({
      upload: (_actor, input) => {
        if (options.refuse)
          return Promise.reject(new AttachmentRefusedError('TOO_LARGE', 'The file is too large.'));
        uploads.push({
          filename: input.filename,
          contentType: input.contentType,
          content: input.content.toString('utf8'),
        });
        return Promise.resolve({ id: 'file-1' } as never);
      },
      link: (_customer, owner, ids) => {
        links.push({ owner, ids });
        return Promise.resolve();
      },
      unlink: (owner, ids) => {
        unlinks.push({ owner, ids: ids ?? [] });
        return Promise.resolve();
      },
    }),
  }).tools.find((t) => t.name === 'site_show_mockup');
  if (!tool) throw new Error('Missing tool');
  return {
    uploads,
    links,
    unlinks,
    emitted,
    show: (input: Record<string, unknown>) => tool.handler(input, {} as never),
    callAs: (sub: string | null) => {
      caller = sub;
    },
  };
}

describe('site_show_mockup', () => {
  it('stores the page as the person, links it to the conversation and shows it', async () => {
    const w = world();
    await expect(w.show({ title: '  Export from Orders ', html: page() })).resolves.toEqual({
      shown: true,
      fileId: 'file-1',
    });
    expect(w.uploads).toEqual([
      { filename: 'Export from Orders.html', contentType: 'text/html', content: page() },
    ]);
    expect(w.links).toHaveLength(1);
    expect(w.links[0]?.ids).toEqual(['file-1']);
    expect(w.emitted).toEqual([
      {
        key: 'session-1',
        name: SITE_MOCKUP_EVENT,
        payload: { fileId: 'file-1', title: 'Export from Orders' },
      },
    ]);
  });

  it('refuses anyone but the person who opened the conversation, before anything is written', async () => {
    const w = world();
    w.callAs('site|bob');
    await expect(w.show({ title: 'A', html: page() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(w.uploads).toEqual([]);
  });

  it('takes a title of 80 characters and refuses 81 with nothing written', async () => {
    const w = world();
    await expect(w.show({ title: 'x'.repeat(80), html: page() })).resolves.toMatchObject({
      shown: true,
    });
    await expect(w.show({ title: 'x'.repeat(81), html: page() })).rejects.toMatchObject({
      code: 'INVALID',
      message: /80 characters/,
    });
    expect(w.uploads).toHaveLength(1);
  });

  it.each([
    ['no after screen', page('<section data-mockup="before">Old</section>')],
    [
      'a link',
      page(
        '<section data-mockup="before">Old</section><section data-mockup="after"><a href="/x">Go</a></section>',
      ),
    ],
  ])('sends back the repairs for %s and writes nothing', async (_name, html) => {
    const w = world();
    await expect(w.show({ title: 'A', html })).rejects.toMatchObject({ code: 'INVALID' });
    expect(w.uploads).toEqual([]);
    expect(w.emitted).toEqual([]);
  });

  it('tells the model when the store refuses the file', async () => {
    const w = world({ refuse: true });
    await expect(w.show({ title: 'A', html: page() })).rejects.toMatchObject({
      code: 'INVALID',
      message: /too large/,
    });
    expect(w.links).toEqual([]);
  });

  it('takes the link away again when the conversation cannot show it', async () => {
    const w = world({ failEmit: true });
    await expect(w.show({ title: 'A', html: page() })).rejects.toThrow('store down');
    expect(w.unlinks).toEqual(w.links);
    expect(w.unlinks).toHaveLength(1);
  });

  it('is not offered in a conversation with no customer', () => {
    expect(
      pictureServer({ ...conversation, customerId: null }, () => OPENER, {
        access: () => {
          throw new Error('No caller');
        },
        emit: () => Promise.resolve(),
      }).tools,
    ).toEqual([]);
  });
});
