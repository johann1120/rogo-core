// @vitest-environment jsdom

// The one markdown renderer. Phase 0 (activity-cards-rework) added tables,
// nested lists and a 72-character measure on prose — the three gaps that let
// a 300-word agent write-up render as one 200-character line, or a table in a
// produced document fall back to a wall of pipe characters.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';
import { AttachmentCustomerProvider } from '@/work-tracking/components/attachments/AttachmentCustomer';

import { Markdown } from './markdown';

afterEach(cleanup);

describe('tables', () => {
  it('renders a header row and data rows', () => {
    const source = [
      '| Name | Role |',
      '| --- | --- |',
      '| Ada | Engineer |',
      '| Grace | Admiral |',
    ].join('\n');
    render(<Markdown source={source} />);
    const table = screen.getByRole('table');
    expect(table.querySelectorAll('thead th')).toHaveLength(2);
    expect(screen.getByText('Role')).toBeTruthy();
    expect(screen.getByText('Ada')).toBeTruthy();
    expect(screen.getByText('Admiral')).toBeTruthy();
    expect(table.querySelectorAll('tbody tr')).toHaveLength(2);
  });

  it('is not fooled by a paragraph that merely contains a pipe', () => {
    render(<Markdown source="a | b, not a table" />);
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText('a | b, not a table')).toBeTruthy();
  });
});

describe('nested lists', () => {
  it('nests a two-space-indented item under its parent', () => {
    const source = ['1. Edit README.md', '  - single Edit operation', '2. Read it back'].join('\n');
    render(<Markdown source={source} />);
    const [outer] = screen.getAllByRole('list');
    expect(outer?.tagName).toBe('OL');
    const inner = outer?.querySelector('ul');
    expect(inner).not.toBeNull();
    expect(inner?.textContent).toBe('single Edit operation');
  });

  it('renders a flat list with no nested list element', () => {
    render(<Markdown source={['- one', '- two'].join('\n')} />);
    const [list] = screen.getAllByRole('list');
    expect(list?.querySelectorAll('ul, ol')).toHaveLength(0);
  });
});

describe('measure', () => {
  it('caps a paragraph at 72 characters wide', () => {
    render(<Markdown source="A paragraph of prose." />);
    expect(screen.getByText('A paragraph of prose.').className).toContain('max-w-[72ch]');
  });

  it('caps a list at 72 characters wide', () => {
    render(<Markdown source="- one" />);
    const list = screen.getByRole('list');
    expect(list.parentElement?.className).toContain('max-w-[72ch]');
  });
});

describe('headings', () => {
  it('gets a top gap when it is not the first block', () => {
    render(<Markdown source={['intro paragraph', '', '## Section'].join('\n')} />);
    expect(screen.getByRole('heading', { name: 'Section' }).className).toContain('mt-2');
  });

  it('has no top gap as the very first block', () => {
    render(<Markdown source="# Title" />);
    expect(screen.getByRole('heading', { name: 'Title' }).className).not.toContain('mt-2');
  });
});

describe('code blocks', () => {
  it('keeps full width, uncapped by the prose measure', () => {
    render(<Markdown source={['```', 'const x = 1;', '```'].join('\n')} />);
    const pre = document.querySelector('pre');
    expect(pre?.textContent).toBe('const x = 1;');
    expect(pre?.className).not.toContain('max-w-[72ch]');
  });
});

// ── Inline spans, as they render today (target-chat-and-attachments, Phase 0) ──
//
// Characterization: what the cr-detail render sites and the agent session's
// rows show now, before an `attachment:` image arm exists. An image's `!` is
// not markdown here — it stays a literal "!" and the bracket after it is an
// ordinary link (an anchor for http(s), a plain span for anything else) — and
// no `<img>` is ever built. A later image arm must change only the `attachment:`
// case; everything else here stays exactly as pinned.

function paragraph(source: string): HTMLParagraphElement {
  const { container } = render(<Markdown source={source} />);
  const p = container.querySelector('p');
  if (p === null) throw new Error('no paragraph rendered');
  return p;
}

const ANCHOR_CLASS = 'text-info underline underline-offset-4';

describe('inline spans (characterization)', () => {
  it('renders an http(s) image as a literal "!" and a new-tab link — no image', () => {
    const p = paragraph('![x](https://example.com/a.png)');
    expect(p.innerHTML).toBe(
      `!<a href="https://example.com/a.png" target="_blank" rel="noreferrer" class="${ANCHOR_CLASS}">x</a>`,
    );
    expect(document.querySelector('img')).toBeNull();
  });

  it('renders a non-http link as its label in a span', () => {
    const p = paragraph('see [a](b) here');
    expect(p.innerHTML).toBe('see <span>a</span> here');
    expect(document.querySelector('a')).toBeNull();
  });

  it('renders an https link as an anchor opening in a new tab, no referrer', () => {
    paragraph('[a](https://example.com/docs)');
    const link = screen.getByRole('link', { name: 'a' });
    expect(link.getAttribute('href')).toBe('https://example.com/docs');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noreferrer');
  });

  it('renders inline code, bold and italics as their elements', () => {
    const p = paragraph('run `pnpm check`, **then** _wait_');
    expect(p.querySelector('code')?.textContent).toBe('pnpm check');
    expect(p.querySelector('strong')?.textContent).toBe('then');
    expect(p.querySelector('em')?.textContent).toBe('wait');
    expect(p.textContent).toBe('run pnpm check, then wait');
  });

  it('never pairs a prose `_` with one inside a code span, nor emphasises inside a word', () => {
    const p = paragraph('see (_plans/x.md) and `MAX_RESUMES` in snake_case_name');
    expect(p.querySelector('em')).toBeNull();
    expect(p.querySelector('code')?.textContent).toBe('MAX_RESUMES');
    expect(p.textContent).toBe('see (_plans/x.md) and MAX_RESUMES in snake_case_name');
  });

  it('builds no <img> for any image shape, http, attachment, data: or relative', () => {
    render(
      <Markdown
        source={[
          '![a](https://example.com/a.png)',
          '',
          '![b](attachment:abc)',
          '',
          '![c](data:image/png;base64,AAAA)',
          '',
          '![d](./d.png)',
          '',
          '- ![e](attachment:def)',
          '',
          '> ![f](http://example.com/f.png)',
        ].join('\n')}
      />,
    );
    expect(document.querySelectorAll('img')).toHaveLength(0);
    // The two http(s) ones are links; the other four are spans of their label.
    expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(['a', 'f']);
  });
});

// ── The attached image arm (target-chat-and-attachments, 2.2) ───────────────
//
// `![name](attachment:<uuid>)` — and that shape only — is an `AttachmentImage`, its name the
// alt; a non-uuid `attachment:` ref, and every other image shape, renders exactly as pinned
// above. The arm is length-bounded, so a long line of unclosed `![` scans in linear time.

const SHOT = '00000000-0000-4000-8000-0000000000d1';

function attachedImages(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-slot="attachment-image"]')];
}

describe('attached images', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders ![shot](attachment:<uuid>) as an AttachmentImage with alt "shot"', () => {
    const p = paragraph(`see ![shot](attachment:${SHOT}) here`);
    const [image] = attachedImages();
    expect(attachedImages()).toHaveLength(1);
    // Outside the authed layout the name stands in for the image.
    expect(image?.textContent).toBe('shot');
    expect(p.textContent).toBe('see shot here');
    expect(p.textContent).not.toContain('!');
    expect(document.querySelector('a')).toBeNull();
  });

  it('inside the authed layout reads the file and shows it with its name as the alt', async () => {
    const fetch = vi.fn((_input: string | URL, _init: RequestInit = {}) =>
      Promise.resolve(new Response(new Blob(['png'], { type: 'image/png' }))),
    );
    vi.stubGlobal('fetch', fetch);
    URL.createObjectURL = vi.fn(() => 'blob:http://web.test/1');
    URL.revokeObjectURL = vi.fn();
    render(
      <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
        <AttachmentCustomerProvider customerId="00000000-0000-4000-8000-000000000002">
          <Markdown source={`![shot](attachment:${SHOT})`} />
        </AttachmentCustomerProvider>
      </BrowserApiProvider>,
    );
    const img = await screen.findByRole('img', { name: 'shot' });
    expect(img.getAttribute('src')).toBe('blob:http://web.test/1');
    expect(String(fetch.mock.calls[0]?.[0])).toBe(
      `http://api.test/api/attachments/${SHOT}?customerId=00000000-0000-4000-8000-000000000002`,
    );
  });

  it('draws an HTML mockup reference as a sandboxed frame instead of an image', async () => {
    const html =
      '<!doctype html><p data-mockup="before">Before</p><p data-mockup="after">After</p>';
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(html, { headers: { 'content-type': 'text/html' } })),
      ),
    );
    const createObjectURL = vi.fn();
    URL.createObjectURL = createObjectURL;
    render(
      <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
        <AttachmentCustomerProvider customerId="00000000-0000-4000-8000-000000000002">
          <Markdown source={`Before and after: ![Mockup: Screen](attachment:${SHOT})`} />
        </AttachmentCustomerProvider>
      </BrowserApiProvider>,
    );
    const frame = await screen.findByTitle('Mockup: Screen');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('srcdoc')).toContain('data-mockup="before"');
    expect(screen.queryByRole('img')).toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('takes an empty name, and one in a list item or a quote', () => {
    render(
      <Markdown
        source={[
          `![](attachment:${SHOT})`,
          '',
          `- ![in a list](attachment:${SHOT})`,
          '',
          `> ![in a quote](attachment:${SHOT})`,
        ].join('\n')}
      />,
    );
    expect(attachedImages().map((el) => el.textContent)).toEqual(['', 'in a list', 'in a quote']);
  });

  it('renders ![x](attachment:not-a-uuid) as before: a literal "!" and its label in a span', () => {
    const p = paragraph('![x](attachment:not-a-uuid)');
    expect(p.innerHTML).toBe('!<span>x</span>');
    expect(attachedImages()).toHaveLength(0);
  });

  it('keeps a name over 200 characters out of the arm', () => {
    paragraph(`![${'a'.repeat(201)}](attachment:${SHOT})`);
    expect(attachedImages()).toHaveLength(0);
  });

  it('scans a very long line of unclosed "![" in bounded time', () => {
    const started = performance.now();
    paragraph('!['.repeat(50_000));
    paragraph(`![${'a'.repeat(100_000)}`);
    paragraph(`![a](attachment:${'0'.repeat(100_000)}`);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(attachedImages()).toHaveLength(0);
  });
});

describe('wireframe fences', () => {
  const view = {
    title: 'Intro behind help',
    why: 'The page opens on the table.',
    surface: 'Admin › Model uses',
    before: [
      {
        label: 'Header',
        layout: 'column',
        change: 'changed',
        items: [{ label: 'The model each place…', type: 'text', change: 'moved' }],
      },
    ],
    after: [
      {
        label: 'Header',
        layout: 'row',
        change: 'changed',
        items: [{ label: 'Help', type: 'icon', change: 'added' }],
      },
    ],
  };

  it('draws a ```wireframe fence that fits the schema as the design page does', () => {
    render(
      <Markdown source={['Move it.', '```wireframe', JSON.stringify(view), '```'].join('\n')} />,
    );
    expect(screen.getByText('Admin › Model uses')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Before' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'After' })).toBeTruthy();
    expect(screen.getByText('Help')).toBeTruthy();
    expect(document.querySelector('pre')).toBeNull();
  });

  it('keeps a fence that does not fit, and any other fence, as its source', () => {
    render(<Markdown source={'```wireframe\n| ? |\n```\n\n```ts\nconst a = 1;\n```'} />);
    const pres = [...document.querySelectorAll('pre')].map((pre) => pre.textContent);
    expect(pres).toEqual(['| ? |', 'const a = 1;']);
  });
});
