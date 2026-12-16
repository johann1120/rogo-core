// Repository paths a piece of prose names (model-step-tools 8.1, 13.2): each word with a `/` — or,
// when asked, a bare file name with an extension — quotes, backticks and a closing full stop taken
// off. A word scan, never a backtracking pattern. PURE.

const PATH_CHARS = /^[\w./-]+$/u;
const FILE_NAME = /^[\w-]+\.[a-z]{1,6}$/u;
const SEPARATORS = /[\s,;:()]/u;
const WRAPPERS = new Set(['`', "'", '"']);

// A word less its wrapping quotes and backticks, a closing `.`, and trailing slashes.
function bareOf(word: string): string {
  let start = 0;
  let end = word.length;
  while (start < end && WRAPPERS.has(word.charAt(start))) start += 1;
  while (end > start && (WRAPPERS.has(word.charAt(end - 1)) || word.charAt(end - 1) === '.'))
    end -= 1;
  while (end > start && word.charAt(end - 1) === '/') end -= 1;
  return word.slice(start, end);
}

/** The paths `text` names, each once, in order. */
export function namedPathsIn(text: string, options: { fileNames?: boolean } = {}): string[] {
  const paths = new Set<string>();
  let word = '';
  const flush = (): void => {
    const bare = bareOf(word);
    word = '';
    if (bare === '' || !PATH_CHARS.test(bare) || bare.startsWith('http') || bare.includes('..'))
      return;
    if (bare.includes('/') || (options.fileNames === true && FILE_NAME.test(bare))) paths.add(bare);
  };
  for (const char of text) {
    if (SEPARATORS.test(char)) flush();
    else word += char;
  }
  flush();
  return [...paths];
}
