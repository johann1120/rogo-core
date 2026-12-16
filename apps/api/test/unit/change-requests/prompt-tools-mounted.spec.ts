/* eslint-disable security/detect-non-literal-fs-filename -- the behaviour baseline's own fixture folder */
// Every tool a step's prompt names is mounted on its run (model-step-tools 11.6). Read off the
// behaviour baseline — each activity's prompt as it renders (`prompts/<activity>.md`) and each
// contract's mounted tools (`mounted-tools.json`) — which `behaviour-baseline.spec.ts` and
// `mounted-tools-baseline.spec.ts` hold to the code: a prompt naming a tool its run does not have
// sends the model after a call that cannot be made.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const BASELINE = path.resolve(import.meta.dirname, '../../fixtures/behaviour-baseline');

interface Mounted {
  serves: string[];
  hosted?: string[];
  run?: string[];
  builtIn?: string[];
}

const MOUNTED = JSON.parse(
  readFileSync(path.join(BASELINE, 'mounted-tools.json'), 'utf8'),
) as Record<string, Mounted>;

const toolsOf = (entry: Mounted): string[] => [
  ...(entry.hosted ?? []),
  ...(entry.run ?? []),
  ...(entry.builtIn ?? []),
];

// Every tool any run mounts: a backticked word in a prompt is a tool name only when it is one.
const EVERY_TOOL = new Set(Object.values(MOUNTED).flatMap((entry) => toolsOf(entry)));

// Tool names a prompt also uses as a plain word, never as a call: each with why.
const WORDS: ReadonlyMap<string, string> = new Map([
  ['changes', "a payload field (the high-level design's change list), as well as the tool"],
  ['decisions', "a payload field (the protocol's decisions), as well as the tool"],
]);

function namedTools(prompt: string): string[] {
  const named = new Set<string>();
  for (const match of prompt.matchAll(/`([a-z][a-z0-9_]*)`/gu)) {
    const name = match[1] ?? '';
    if (EVERY_TOOL.has(name) && !WORDS.has(name)) named.add(name);
  }
  return [...named].toSorted((a, b) => a.localeCompare(b));
}

const cases = Object.entries(MOUNTED).flatMap(([contract, entry]) =>
  entry.serves
    .filter((activity) => existsSync(path.join(BASELINE, 'prompts', `${activity}.md`)))
    .map((activity) => ({ contract, activity, entry })),
);

describe('every tool a prompt names is mounted on its run', () => {
  it('covers the activities the baseline renders', () => {
    expect(cases.length).toBeGreaterThan(10);
  });

  it.each(cases)('$activity ($contract)', ({ activity, entry }) => {
    const prompt = readFileSync(path.join(BASELINE, 'prompts', `${activity}.md`), 'utf8');
    const mounted = new Set(toolsOf(entry));
    expect(namedTools(prompt).filter((name) => !mounted.has(name))).toEqual([]);
  });
});
