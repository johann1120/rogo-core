import { Lexer, type Token, type Tokens } from 'marked';

export interface Inline {
  readonly text: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly code?: boolean;
  readonly link?: string;
  readonly lineBreak?: boolean;
}

export type Block =
  | { readonly kind: 'heading'; readonly level: number; readonly inlines: Inline[] }
  | { readonly kind: 'paragraph'; readonly inlines: Inline[] }
  | { readonly kind: 'quote'; readonly inlines: Inline[] }
  | { readonly kind: 'list'; readonly ordered: boolean; readonly items: ListItem[] }
  | { readonly kind: 'table'; readonly header: Inline[][]; readonly rows: Inline[][][] }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'rule' };

export interface ListItem {
  readonly depth: number;
  readonly inlines: Inline[];
}

type Style = Pick<Inline, 'bold' | 'italic' | 'link'>;

const SAFE_LINK = /^(?:https?:|mailto:)/i;

export function safeLink(href: string): string | undefined {
  return SAFE_LINK.test(href.trim()) ? href.trim() : undefined;
}

function inlinesOf(tokens: readonly Token[] | undefined, style: Style = {}): Inline[] {
  const out: Inline[] = [];
  for (const token of tokens ?? []) {
    switch (token.type) {
      case 'strong': {
        out.push(...inlinesOf((token as Tokens.Strong).tokens, { ...style, bold: true }));
        break;
      }
      case 'em': {
        out.push(...inlinesOf((token as Tokens.Em).tokens, { ...style, italic: true }));
        break;
      }
      case 'del': {
        out.push(...inlinesOf((token as Tokens.Del).tokens, style));
        break;
      }
      case 'link': {
        const link = token as Tokens.Link;
        const href = safeLink(link.href);
        out.push(...inlinesOf(link.tokens, href === undefined ? style : { ...style, link: href }));
        break;
      }
      case 'codespan': {
        out.push({ ...style, text: (token as Tokens.Codespan).text, code: true });
        break;
      }
      case 'br': {
        out.push({ text: '\n', lineBreak: true });
        break;
      }
      case 'image': {
        out.push({ ...style, text: (token as Tokens.Image).text });
        break;
      }
      case 'text': {
        const text = token as Tokens.Text;
        if (text.tokens && text.tokens.length > 0) out.push(...inlinesOf(text.tokens, style));
        else out.push({ ...style, text: decoded(text.text) });
        break;
      }
      default: {
        if ('text' in token && typeof token.text === 'string')
          out.push({ ...style, text: decoded(token.text) });
      }
    }
  }
  return out;
}

const ENTITIES = new Map([
  ['&amp;', '&'],
  ['&lt;', '<'],
  ['&gt;', '>'],
  ['&quot;', '"'],
  ['&#39;', "'"],
]);

function decoded(text: string): string {
  return text.replaceAll(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES.get(entity) ?? entity);
}

function listItems(list: Tokens.List, depth: number): ListItem[] {
  const out: ListItem[] = [];
  for (const item of list.items) {
    const own: Token[] = [];
    const nested: Tokens.List[] = [];
    for (const token of item.tokens) {
      if (token.type === 'list') nested.push(token as Tokens.List);
      else own.push(token);
    }
    out.push({ depth, inlines: inlinesOf(own.flatMap((token) => blockInlines(token))) });
    for (const child of nested) out.push(...listItems(child, depth + 1));
  }
  return out;
}

function blockInlines(token: Token): Token[] {
  if ((token.type === 'paragraph' || token.type === 'text') && 'tokens' in token)
    return token.tokens;
  return [token];
}

function blocksOf(tokens: readonly Token[]): Block[] {
  const out: Block[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'heading': {
        const heading = token as Tokens.Heading;
        out.push({ kind: 'heading', level: heading.depth, inlines: inlinesOf(heading.tokens) });
        break;
      }
      case 'paragraph': {
        out.push({ kind: 'paragraph', inlines: inlinesOf((token as Tokens.Paragraph).tokens) });
        break;
      }
      case 'blockquote': {
        for (const inner of blocksOf((token as Tokens.Blockquote).tokens)) {
          out.push('inlines' in inner ? { kind: 'quote', inlines: inner.inlines } : inner);
        }
        break;
      }
      case 'list': {
        const list = token as Tokens.List;
        out.push({ kind: 'list', ordered: list.ordered, items: listItems(list, 0) });
        break;
      }
      case 'table': {
        const table = token as Tokens.Table;
        out.push({
          kind: 'table',
          header: table.header.map((cell) => inlinesOf(cell.tokens)),
          rows: table.rows.map((row) => row.map((cell) => inlinesOf(cell.tokens))),
        });
        break;
      }
      case 'code': {
        out.push({ kind: 'code', text: (token as Tokens.Code).text });
        break;
      }
      case 'hr': {
        out.push({ kind: 'rule' });
        break;
      }
      case 'html': {
        out.push({ kind: 'paragraph', inlines: [{ text: (token as Tokens.HTML).text.trim() }] });
        break;
      }
      case 'text': {
        out.push({ kind: 'paragraph', inlines: inlinesOf([token]) });
        break;
      }
      default: {
        break;
      }
    }
  }
  return out;
}

export function markdownBlocks(source: string): Block[] {
  return blocksOf(new Lexer({ gfm: true }).lex(source));
}

export function plainText(inlines: readonly Inline[]): string {
  return inlines.map((inline) => inline.text).join('');
}
