/* eslint-disable security/detect-non-literal-regexp -- only a single bracket character class is compiled; repetition and wildcard matching use the memoized matcher. */
/* eslint-disable security/detect-object-injection -- indexes address parsed Git byte frames, pathspec tokens, or explicitly requested attribute/environment names. */
interface MatchToken {
  readonly kind: 'byte' | 'one' | 'star' | 'directories' | 'class';
  readonly value?: string;
  readonly slash?: boolean;
  readonly expression?: RegExp;
}
const classes: Readonly<Record<string, string>> = {
  alnum: 'A-Za-z0-9',
  alpha: 'A-Za-z',
  blank: String.raw` \t`,
  cntrl: String.raw`\x00-\x1f\x7f`,
  digit: '0-9',
  graph: String.raw`\x21-\x7e`,
  lower: 'a-z',
  print: String.raw`\x20-\x7e`,
  punct: String.raw`!"#$%&'()*+,\-./:;<=>?@[\\\]\^_\x60{|}~`,
  space: String.raw` \t\r\n\v\f`,
  upper: 'A-Z',
  xdigit: 'A-Fa-f0-9',
};
function characterClass(
  pattern: string,
  start: number,
): { token: MatchToken; end: number } | undefined {
  let cursor = start + 1;
  let body = '';
  if (pattern[cursor] === '!' || pattern[cursor] === '^') {
    body = '^';
    cursor++;
  }
  if (pattern[cursor] === ']') {
    body += String.raw`\]`;
    cursor++;
  }
  while (cursor < pattern.length && pattern[cursor] !== ']') {
    const named = namedClass(pattern, cursor);
    if (named) {
      body += named.body;
      cursor = named.end;
      continue;
    }
    if (pattern[cursor] === '\\' && cursor + 1 < pattern.length) {
      cursor++;
      const escaped = pattern[cursor] ?? '';
      body += /[\\\]^-]/.test(escaped) ? `\\${escaped}` : escaped;
    } else body += pattern[cursor] ?? '';
    cursor++;
  }
  if (cursor === pattern.length) return undefined;
  return { token: classToken(body), end: cursor + 1 };
}
function classToken(body: string): MatchToken {
  try {
    return { kind: 'class', expression: new RegExp(`^[${body}]$`) };
  } catch (error) {
    // silent-catch-ok: Git wildmatch treats malformed bracket expressions as no match.
    if (!(error instanceof SyntaxError)) throw error;
    return { kind: 'class', expression: /$a/ };
  }
}

function namedClass(pattern: string, cursor: number): { body: string; end: number } | undefined {
  if (pattern[cursor] !== '[' || pattern[cursor + 1] !== ':') return undefined;
  const end = pattern.indexOf(':]', cursor + 2);
  const body = classes[pattern.slice(cursor + 2, end)] ?? String.raw`\x00`;
  return end === -1 ? undefined : { body, end: end + 2 };
}

function star(
  pattern: string,
  start: number,
  pathname: boolean,
): { token: MatchToken; end: number } {
  let end = start + 1;
  while (pattern[end] === '*') end++;
  const recursive =
    pathname &&
    end - start > 1 &&
    (start === 0 || pattern[start - 1] === '/') &&
    (end === pattern.length || pattern[end] === '/');
  if (recursive && pattern[end] === '/') return { token: { kind: 'directories' }, end: end + 1 };
  return { token: { kind: 'star', slash: !pathname || recursive }, end };
}
function tokensOf(pattern: string, pathname: boolean): MatchToken[] {
  const tokens: MatchToken[] = [];
  let cursor = 0;
  while (cursor < pattern.length) {
    const value = pattern[cursor];
    switch (value) {
      case '*': {
        const parsed = star(pattern, cursor, pathname);
        tokens.push(parsed.token);
        cursor = parsed.end;
        break;
      }
      case '[': {
        const parsed = characterClass(pattern, cursor);
        tokens.push(parsed?.token ?? { kind: 'class', expression: /$a/ });
        cursor = parsed?.end ?? cursor + 1;
        break;
      }
      case '?': {
        tokens.push({ kind: 'one', slash: !pathname });
        cursor++;
        break;
      }
      case '\\': {
        cursor++;
        tokens.push({ kind: 'byte', value: pattern[cursor] ?? '\0' });
        cursor++;
        break;
      }
      default: {
        tokens.push({ kind: 'byte', value: value ?? '\0' });
        cursor++;
      }
    }
  }
  return tokens;
}
/** Memoized byte wildmatch avoids regex backtracking on wildcard-rich pathspecs. */
export function gitWildmatch(pattern: string, pathname: boolean): (name: string) => boolean {
  const tokens = tokensOf(pattern, pathname);
  return (name) => {
    const memo = new Map<string, boolean>();
    const visit = (tokenIndex: number, nameIndex: number): boolean => {
      const key = `${String(tokenIndex)}:${String(nameIndex)}`;
      const known = memo.get(key);
      if (known !== undefined) return known;
      const token = tokens[tokenIndex];
      const byte = name[nameIndex];
      let matched: boolean;
      if (!token) matched = nameIndex === name.length;
      else if (token.kind === 'star')
        matched =
          visit(tokenIndex + 1, nameIndex) ||
          (byte !== undefined &&
            (token.slash === true || byte !== '/') &&
            visit(tokenIndex, nameIndex + 1));
      else if (token.kind === 'directories')
        matched =
          visit(tokenIndex + 1, nameIndex) ||
          directoryEnds(name, nameIndex).some((end) => visit(tokenIndex + 1, end));
      else
        matched =
          byte !== undefined &&
          singleByte(token, byte, pathname) &&
          visit(tokenIndex + 1, nameIndex + 1);
      memo.set(key, matched);
      return matched;
    };
    return visit(0, 0);
  };
}
function directoryEnds(name: string, start: number): number[] {
  const ends: number[] = [];
  for (let cursor = start; cursor < name.length; cursor++)
    if (name[cursor] === '/') ends.push(cursor + 1);
  return ends;
}
function singleByte(token: MatchToken, byte: string, pathname: boolean): boolean {
  switch (token.kind) {
    case 'byte': {
      return token.value === byte;
    }
    case 'one': {
      return token.slash === true || byte !== '/';
    }
    case 'class': {
      return (!pathname || byte !== '/') && (token.expression?.test(byte) ?? false);
    }
    default: {
      return false;
    }
  }
}
