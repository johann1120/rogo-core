import {
  ATTACHMENT_MOCKUP_MAX_BYTES,
  formDescriptorSchema,
  formValuesSchema,
  mockupProposalSchema,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  MOCKUP_GUIDE,
  mockupAuthoring,
  mockupErrors,
} from '../../../src/work-tracking/core/domain/mockup.js';
import {
  buildFormTarget,
  formProposalSchema,
  WIREFRAME_GUIDE,
} from '../../../src/work-tracking/core/target-chat/targets/form.js';
import { workItemChatTools } from '../../../src/work-tracking/core/work-items/chat-target.js';

const CUSTOMER = '00000000-0000-4000-8000-000000000001';
const BEFORE = '<section data-mockup="before">Old screen</section>';
const AFTER = '<section data-mockup="after">Changed screen</section>';
const documentOf = (body = `${BEFORE}${AFTER}`, head = '') =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
const mockup = (html = documentOf()) => ({ title: 'Move the intro behind Help', html });
const check = (html: string) => mockupErrors({ html });

const DESCRIPTOR = formDescriptorSchema.parse({
  version: 1,
  purpose: 'A work item draft',
  fields: [
    { key: 'description', kind: 'markdown', label: 'Description' },
    { key: 'mockup', kind: 'mockup', label: 'Screen mockup' },
  ],
});

describe('the mockup authoring check', () => {
  it('takes a complete before/after mockup with local interaction', () => {
    expect(
      check(
        documentOf(
          `${BEFORE}${AFTER}<button onclick="document.body.dataset.tab='after'">After</button>`,
        ),
      ),
    ).toEqual([]);
    expect(
      check(
        documentOf(
          `${BEFORE}${AFTER}<details><summary>Before</summary>Old</details>`,
          '<style>body{color:var(--foreground)}</style>',
        ),
      ),
    ).toEqual([]);
  });

  it.each([
    ['a link', '<a href="#before">Before</a>'],
    ['a link elsewhere', '<a href="/work">Work</a>'],
    ['an image map area', '<map name="m"><area href="#x" alt="x"></map>'],
    ['a base', '<base href="/">'],
    ['a meta refresh', '<meta http-equiv="Refresh" content="0;url=/x">'],
    ['a form', '<form><button>Go</button></form>'],
  ])('refuses %s, which navigates, with its repair', (_name, element) => {
    expect(check(documentOf(`${BEFORE}${AFTER}${element}`)).join(' ')).toContain(
      'Remove anything that navigates',
    );
  });

  it('keeps an anchor without href, which navigates nowhere', () => {
    expect(check(documentOf(`${BEFORE}${AFTER}<a id="top">Top</a>`))).toEqual([]);
  });

  it('builds the guide from the authoring lines, with or without scripts', () => {
    const site = mockupAuthoring('the site’s look', { scripts: false });
    expect(site.join('\n')).toContain('in the site’s look');
    expect(site.join('\n')).toContain('No scripts; toggles and tabs in CSS only');
    expect(site.at(-1)).toBe(`Keep HTML under ${String(ATTACHMENT_MOCKUP_MAX_BYTES)} UTF-8 bytes.`);
    for (const line of mockupAuthoring('Rogo’s look', { scripts: true }).slice(0, -1))
      expect(MOCKUP_GUIDE).toContain(line);
  });

  it('bounds UTF-8 bytes, including multibyte text, independently of markdown limits', () => {
    const base = documentOf();
    const boundary = base.replace(
      'Old screen',
      'a'.repeat(ATTACHMENT_MOCKUP_MAX_BYTES - Buffer.byteLength(base) + 'Old screen'.length),
    );
    expect(Buffer.byteLength(boundary)).toBe(ATTACHMENT_MOCKUP_MAX_BYTES);
    expect(check(boundary)).toEqual([]);
    expect(mockupProposalSchema.safeParse(mockup(boundary)).success).toBe(true);
    const tooBig = boundary.replace('Changed screen', 'Changed screené');
    expect(check(tooBig).join(' ')).toContain('UTF-8 bytes');
    expect(mockupProposalSchema.safeParse(mockup(tooBig)).success).toBe(false);
  });

  it.each([
    documentOf().replace('<!doctype html>', ''),
    documentOf() + documentOf(),
    documentOf().replace('</html>', '<html></html></html>'),
    '<!doctype html><p>A fragment</p>',
  ])('refuses anything other than one complete HTML document', (html) => {
    expect(check(html).join(' ')).toContain('one complete HTML document');
  });

  it.each([
    ['src', '<img src="https://example.test/shot.png">'],
    ['unquoted src', '<script src=//example.test/app.js></script>'],
    ['href', '<link href="HTTPS://example.test/app.css" rel="stylesheet">'],
    ['HTML-encoded src', '<img alt="a > b" src="https&#58;//example.test/shot.png">'],
    ['srcset', '<img srcset="local.png 1x, //example.test/large.png 2x">'],
    ['style attribute', '<div style="background: url(https://example.test/a.png)"></div>'],
    ['style url', '<style>body{background:url("//example.test/a.png")}</style>'],
    ['style import', '<style>@import "https://example.test/a.css";</style>'],
    ['style import url', '<style>@import url(https://example.test/a.css);</style>'],
  ])('refuses an external load at %s', (_site, html) => {
    expect(check(documentOf(`${BEFORE}${AFTER}${html}`)).join(' ')).toContain(
      'Remove external loads',
    );
  });

  it('ignores script bodies, HTML/CSS comments, and prose URLs', () => {
    const html = documentOf(
      `${BEFORE}${AFTER}
      <p title="a &gt; b and &lt;!doctype html&gt;">Visit https://example.test; src="https://example.test" is prose.</p>
      <!-- <img src="https://example.test/no.png"> <!doctype html><html> -->
      <script>
        // src="https://example.test/a.js" and url(https://example.test/a)
        const example = '<link href="https://example.test/a.css">';
        const marker = 'data-mockup="before"';
      </script>`,
      '<style>/* @import "https://example.test/a.css"; */ p{color:var(--info)}</style>',
    );
    expect(check(html)).toEqual([]);
  });

  it.each([
    'before',
    'after',
  ])('requires the actual %s marker, not a comment or a script example', (marker) => {
    const html = documentOf()
      .replace(`data-mockup="${marker}"`, '')
      .replace(
        '</body>',
        `<!-- data-mockup="${marker}" --><script>const example='<div data-mockup="${marker}">';</script></body>`,
      );
    expect(check(html).join(' ')).toContain(`data-mockup="${marker}"`);
  });
});

describe('the mockup proposal', () => {
  it('is a bounded object in form values and proposals, never markdown text', () => {
    expect(
      formValuesSchema.safeParse({
        mockup: mockup(),
        title: 'Keep existing kinds',
        list: ['one'],
        empty: null,
      }).success,
    ).toBe(true);
    const schema = formProposalSchema(DESCRIPTOR);
    expect(schema.safeParse({ mockup: mockup() }).success).toBe(true);
    expect(schema.safeParse({ mockup: documentOf() }).success).toBe(false);
    expect(schema.safeParse({ mockup: { ...mockup(), title: '' } }).success).toBe(false);
    expect(schema.safeParse({ mockup: { ...mockup(), extra: true } }).success).toBe(false);
    expect(schema.safeParse({ mockup: mockup(documentOf().replace(AFTER, '')) }).success).toBe(
      false,
    );
    expect(
      schema.safeParse({
        mockup: mockup(documentOf(`${BEFORE}${AFTER}<img src="https://example.test/a">`)),
      }).success,
    ).toBe(false);
  });

  it('registers a work-item guide without changing the generic form guide', async () => {
    const context = {
      customerId: CUSTOMER,
      ref: { customerId: CUSTOMER, formId: 'new:request' },
      state: {},
      descriptor: DESCRIPTOR,
    };
    const own = buildFormTarget({ type: 'work_item', guide: MOCKUP_GUIDE });
    const generic = buildFormTarget({ type: 'form' });
    expect((await own.describe(context)).context).toContain(MOCKUP_GUIDE);
    expect((await own.describe(context)).context).not.toContain(WIREFRAME_GUIDE);
    expect((await generic.describe(context)).context).toContain(WIREFRAME_GUIDE);
    for (const token of [
      '--background',
      '--card',
      '--border',
      '--muted-foreground',
      '--accent',
      '--success',
      '--warning',
      '--destructive',
      '--info',
    ])
      expect(MOCKUP_GUIDE).toContain(token);
  });
});

describe('mockup_check', () => {
  it('checks without uploading, storing or emitting a proposal', async () => {
    // No attachment or target-chat service is registered: a writing tool could not succeed.
    const tools = workItemChatTools({
      customerId: CUSTOMER,
      ref: { customerId: CUSTOMER, formId: 'new:request' },
      state: () => ({}),
      descriptor: () => null,
    });
    const tool = tools.find((candidate) => candidate.name === 'mockup_check');
    if (tool === undefined) throw new Error('missing mockup_check');
    const ctx: SessionToolContext = {
      callId: 'check',
      emitEvent: () => {
        throw new Error('a check must not emit');
      },
      awaitOwnerAnswer: () => Promise.reject(new Error('a check must not ask the owner')),
    };
    await expect(tool.handler(mockup(), ctx)).resolves.toEqual({ ok: true });
    await expect(tool.handler(mockup(documentOf(BEFORE)), ctx)).resolves.toMatchObject({
      ok: false,
      refusals: [expect.stringContaining('after')],
    });
    await expect(tool.handler({ title: '', html: '' }, ctx)).resolves.toMatchObject({ ok: false });
  });
});
