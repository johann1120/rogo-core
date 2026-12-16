// Exact-match edits over several files, all or none (model-step-tools 7.1): the one rule the
// developer's `edit_files` and the Ask hotfix's `edit` both apply. Each `old` must occur once in its
// file — or `all` its occurrences — on the text the call's earlier edits leave; any miss names every
// edit that missed, and nothing is to be written. Pure: the caller reads and writes.

export interface ExactEdit {
  readonly path: string;
  readonly old: string;
  readonly new: string;
  readonly all?: boolean | undefined;
}

export type ExactEditPlan =
  | { kind: 'planned'; texts: ReadonlyMap<string, string>; counts: ReadonlyMap<string, number> }
  | { kind: 'missed'; misses: string[] };

function occurrences(text: string, needle: string): number {
  let count = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length))
    count += 1;
  return count;
}

/** The files' new texts after every edit, or every edit that missed. `read` gives null for none. */
export async function planExactEdits(
  edits: readonly ExactEdit[],
  read: (path: string) => Promise<string | null>,
): Promise<ExactEditPlan> {
  const texts = new Map<string, string>();
  const counts = new Map<string, number>();
  const misses: string[] = [];
  for (const [index, change] of edits.entries()) {
    const at = `edit ${String(index + 1)} (${change.path})`;
    if (change.old === '') {
      misses.push(`${at}: \`old\` is empty`);
      continue;
    }
    const text = texts.get(change.path) ?? (await read(change.path));
    if (text === null) {
      misses.push(`${at}: the file is not there`);
      continue;
    }
    const found = occurrences(text, change.old);
    if (found === 0) {
      misses.push(`${at}: \`old\` is not in the file`);
      continue;
    }
    if (found > 1 && change.all !== true) {
      misses.push(
        `${at}: \`old\` occurs ${String(found)} times — give more context, or set \`all\``,
      );
      continue;
    }
    texts.set(
      change.path,
      change.all === true
        ? text.replaceAll(change.old, change.new)
        : text.replace(change.old, () => change.new),
    );
    counts.set(change.path, (counts.get(change.path) ?? 0) + found);
  }
  return misses.length > 0 ? { kind: 'missed', misses } : { kind: 'planned', texts, counts };
}

/**
 * A call's edits as complete file contents (the Ask hotfix, 7.1): a whole-content edit as it is,
 * every exact replacement planned on the text the call's earlier edits leave; a miss refuses the
 * call with every edit that missed.
 */
export async function contentsOfEdits(
  edits: readonly ({ path: string; content: string } | ExactEdit)[],
  read: (path: string) => Promise<string | null>,
): Promise<{ path: string; content: string }[]> {
  const written = new Map<string, string>();
  const misses: string[] = [];
  for (const [index, change] of edits.entries()) {
    if ('content' in change) {
      written.set(change.path, change.content);
      continue;
    }
    const plan = await planExactEdits(
      [change],
      async (rel) => written.get(rel) ?? (await read(rel)),
    );
    if (plan.kind === 'missed') {
      misses.push(
        ...plan.misses.map((miss) => miss.replace(/^edit 1/u, `edit ${String(index + 1)}`)),
      );
      continue;
    }
    for (const [rel, text] of plan.texts) written.set(rel, text);
  }
  if (misses.length > 0) throw new Error(`Nothing was edited: ${misses.join('; ')}.`);
  return [...written].map(([file, content]) => ({ path: file, content }));
}
