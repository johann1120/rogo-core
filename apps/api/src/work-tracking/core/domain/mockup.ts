// A mockup is proposed, never uploaded by a model. These authoring checks give the model useful
// repairs; they are not a sanitizer. The iframe sandbox and its CSP enforce isolation at runtime.

import { ATTACHMENT_MOCKUP_MAX_BYTES, type MockupProposal } from '@rogo/api-schemas';
import { type DefaultTreeAdapterTypes, parse } from 'parse5';

const DOCTYPE = /<!doctype\s+html\s*>/gi;
const CSS_URL = /\burl\(\s*["']?([^\s"')]+)/gi;
const CSS_IMPORT = /@import\s+["']([^"']*)["']/gi;
const EXTERNAL = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

type HtmlNode = DefaultTreeAdapterTypes.Node;
type HtmlElement = DefaultTreeAdapterTypes.Element;

function nodesOf(document: DefaultTreeAdapterTypes.Document): HtmlNode[] {
  const nodes: HtmlNode[] = [];
  const pending: HtmlNode[] = [document];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === undefined) continue;
    nodes.push(node);
    if ('childNodes' in node) pending.push(...node.childNodes);
    if ('content' in node) pending.push(node.content);
  }
  return nodes;
}

// Use the parser's source spans to ignore comments and text (including script/style/textarea
// bodies), while retaining ignored duplicate doctypes/root tags in the original source.
function structureOf(html: string, nodes: readonly HtmlNode[]): string {
  const spans = nodes
    .flatMap((node) => {
      const location = node.sourceCodeLocation;
      if (location === undefined || location === null) return [];
      if (node.nodeName === '#text' || node.nodeName === '#comment') return [location];
      return 'tagName' in node ? Object.values(node.sourceCodeLocation?.attrs ?? {}) : [];
    })
    .toSorted((a, b) => a.startOffset - b.startOffset);
  const parts: string[] = [];
  let at = 0;
  for (const span of spans) {
    parts.push(html.slice(at, span.startOffset));
    at = span.endOffset;
  }
  parts.push(html.slice(at));
  return parts.join(' ');
}

function cssHasExternalLoad(css: string): boolean {
  const source = css.replaceAll(/\/\*[\s\S]*?\*\//g, '');
  return [CSS_URL, CSS_IMPORT].some((site) =>
    [...source.matchAll(site)].some((load) => EXTERNAL.test(load[1] ?? '')),
  );
}

function isExternalAttribute({ name, value }: { name: string; value: string }): boolean {
  if (name === 'style') return cssHasExternalLoad(value);
  if (name === 'src' || name === 'href') return EXTERNAL.test(value.trim());
  return name === 'srcset' && value.split(',').some((entry) => EXTERNAL.test(entry.trim()));
}

function externalLoads(elements: readonly HtmlElement[]): boolean {
  return elements.some((element) => {
    if (element.attrs.some((attribute) => isExternalAttribute(attribute))) return true;
    if (element.tagName !== 'style') return false;
    const css = element.childNodes
      .flatMap((node) => ('value' in node ? [node.value] : []))
      .join('');
    return cssHasExternalLoad(css);
  });
}

function navigates(element: HtmlElement): boolean {
  const has = (name: string) => element.attrs.some((attribute) => attribute.name === name);
  if (element.tagName === 'a') return has('href');
  if (element.tagName === 'meta')
    return element.attrs.some(
      (attribute) =>
        attribute.name === 'http-equiv' && attribute.value.trim().toLowerCase() === 'refresh',
    );
  return ['area', 'base', 'form'].includes(element.tagName);
}

function hasMarker(elements: readonly HtmlElement[], value: string): boolean {
  return elements.some((element) =>
    element.attrs.some(
      (attribute) => attribute.name === 'data-mockup' && attribute.value === value,
    ),
  );
}

export function mockupErrors({ html }: Pick<MockupProposal, 'html'>): string[] {
  if (Buffer.byteLength(html, 'utf8') > ATTACHMENT_MOCKUP_MAX_BYTES) {
    return [`Keep the mockup under ${String(ATTACHMENT_MOCKUP_MAX_BYTES)} UTF-8 bytes.`];
  }
  const errors: string[] = [];
  const nodes = nodesOf(parse(html, { sourceCodeLocationInfo: true }));
  const elements = nodes.filter((node): node is HtmlElement => 'tagName' in node);
  const source = structureOf(html, nodes);
  if (
    !/^\s*<!doctype\s+html\s*>/i.test(source) ||
    [...source.matchAll(DOCTYPE)].length !== 1 ||
    [...source.matchAll(/<html(?:\s|>)/gi)].length !== 1 ||
    [...source.matchAll(/<\/html\s*>/gi)].length !== 1
  ) {
    errors.push(
      'Send one complete HTML document, starting with <!doctype html> and one <html> root.',
    );
  }
  if (elements.some((element) => navigates(element))) {
    errors.push(
      'Remove anything that navigates: links with href, area, base, meta refresh and forms; show a link as styled text.',
    );
  }
  if (externalLoads(elements)) {
    errors.push(
      'Remove external loads from src, href, srcset and CSS @import/url(); keep the mockup self-contained.',
    );
  }
  if (!hasMarker(elements, 'before'))
    errors.push('Mark the current screen with data-mockup="before".');
  if (!hasMarker(elements, 'after'))
    errors.push('Mark the changed screen with data-mockup="after".');
  return errors;
}

export const MOCKUP_BYTE_CAP = `Keep HTML under ${String(ATTACHMENT_MOCKUP_MAX_BYTES)} UTF-8 bytes.`;

export function mockupAuthoring(look: string, { scripts }: { scripts: boolean }): string[] {
  return [
    `Read the real screen first. Use its actual labels and layout, in ${look}: show only the part that changes plus enough surrounding UI to place it. Show before and after, side by side or with a working toggle, and mark what changed, moved, was added or removed.`,
    `Write one complete <!doctype html><html> document. Mark the current screen data-mockup="before" and the proposed screen data-mockup="after". Keep it self-contained: no external src, href, srcset, CSS @import or url() loads. ${
      scripts
        ? 'Inline CSS and scripts for toggles and tabs are allowed; the page isolates them.'
        : 'No scripts; toggles and tabs in CSS only, e.g. :checked or <details>.'
    }`,
    'Use the CSS variables supplied by the frame: var(--background), var(--foreground), var(--card), var(--card-foreground), var(--border), var(--muted), var(--muted-foreground), var(--primary), var(--primary-foreground), var(--accent), var(--success), var(--warning), var(--destructive), var(--info). These are actual CSS colors and follow the app’s light/dark theme. Avoid fixed light backgrounds and raw palette colors.',
    MOCKUP_BYTE_CAP,
  ];
}

export const MOCKUP_GUIDE = [
  'When asked for a wireframe or a UI change, draw one realistic HTML screen mockup in the `mockup` field, as { title, html }, instead of a wireframe fence in a markdown field.',
  ...mockupAuthoring('Rogo’s look', { scripts: true }).slice(0, -1),
  `${MOCKUP_BYTE_CAP} Call mockup_check({ title, html }), repair any refusals, then propose({ changes: { mockup: { title, html } }, rationale }). The person previews it and accepts or dismisses it; Accept uploads the HTML and inserts its attachment into the description. Do not upload or invent attachment ids yourself.`,
].join('\n');
