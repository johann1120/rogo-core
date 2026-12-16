// An obligation's title and body (obligation-readability Phase 1, 1.1) — the short plain line a
// person scans a list of obligations by, and the rest of the rule, left as Markdown. Pure, and
// here rather than in the api so the web splits a record stored before obligations carried a
// `title` the same way the extractor stamps one.
//
//   **Sentence label.** Rest …   title "Sentence label", body "Rest …"
//   **Label** is … / **Label**: … title "Label", body the whole text (it still reads as a sentence)
//   No label                     title the whole first sentence, never cut; body the whole
//
// The title is always plain text: code spans lose their backticks, bold and emphasis their
// markers, a link keeps its label.

import { collapseWhitespace } from '../primitives/text.js';

export interface ObligationText {
  title: string;
  body: string;
}

const LEADING_LABEL = /^\*\*(.+?)\*\*/s;
const SENTENCE_END = /[.!?]$/;

/**
 * Whether an item's text opens with a sentence label — a leading bold span ending in `.` / `!` /
 * `?` (`**A start is claimed once.** …`), the shape whose title stands as a sentence of its own.
 * The text is an item's, its tags already stripped. The document lint requires it on every list
 * item (obligation-readability 4.2).
 */
export function hasSentenceLabel(text: string): boolean {
  const label = LEADING_LABEL.exec(text.trim());
  return label !== null && SENTENCE_END.test((label[1] ?? '').trim());
}

export function splitObligation(text: string): ObligationText {
  const trimmed = text.trim();
  const label = LEADING_LABEL.exec(trimmed);
  if (label !== null) {
    const inner = (label[1] ?? '').trim();
    if (SENTENCE_END.test(inner)) {
      return {
        title: plainObligationText(inner.replace(/\.$/, '')),
        body: upperFirst(trimmed.slice(label[0].length).trim()),
      };
    }
    return { title: plainObligationText(trimEndOf(inner, ',:;')), body: trimmed };
  }
  return { title: plainObligationText(firstSentence(trimmed)), body: trimmed };
}

// The first sentence: up to a `.` / `!` / `?` followed by whitespace or the end, or a line break
// (a folded sub-bullet starts on a line of its own) — never a `.` inside a code span.
function firstSentence(text: string): string {
  let inCode = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (char === '`') inCode = !inCode;
    else if (char === '\n' && !inCode) return text.slice(0, index).trim();
    else if (!inCode && /[.!?]/.test(char) && /^(\s|$)/.test(text.slice(index + 1, index + 2))) {
      return text.slice(0, char === '.' ? index : index + 1).trim();
    }
  }
  return text.replace(/\.$/, '');
}

// The text without any run of `chars` at its end.
function trimEndOf(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
}

function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Markdown as plain text: code spans, bold, emphasis and links reduced to their words. */
export function plainObligationText(markdown: string): string {
  return collapseWhitespace(
    markdown
      .split(/(`[^`]*`)/)
      .map((part) => (part.startsWith('`') && part.endsWith('`') ? part.slice(1, -1) : prose(part)))
      .join(''),
  );
}

// Prose outside code spans: a link's label kept, `*` and `__` markers dropped, and a `_` dropped
// only where it opens or closes emphasis — never inside a word (`snake_case`).
function prose(part: string): string {
  const unmarked = withoutLinks(part).replaceAll('*', '').replaceAll('__', '');
  let out = '';
  for (let index = 0; index < unmarked.length; index += 1) {
    const char = unmarked.charAt(index);
    const before = isWordChar(unmarked.charAt(index - 1));
    const after = isWordChar(unmarked.charAt(index + 1));
    if (char === '_' && before !== after) continue;
    out += char;
  }
  return out;
}

// `[label](target)` and `![label](target)` as their label.
function withoutLinks(text: string): string {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const close = text.indexOf('](', index);
    const open = close === -1 ? -1 : text.lastIndexOf('[', close);
    const end = close === -1 ? -1 : text.indexOf(')', close);
    if (open < index || end === -1) {
      out += text.slice(index);
      break;
    }
    const bang = open > index && text.charAt(open - 1) === '!' ? 1 : 0;
    out += text.slice(index, open - bang) + text.slice(open + 1, close);
    index = end + 1;
  }
  return out;
}

function isWordChar(char: string): boolean {
  return char !== '' && /\w/.test(char);
}
