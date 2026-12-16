/* eslint-disable security/detect-object-injection -- indexes address parsed Git byte frames, pathspec tokens, or explicitly requested environment names. */
import path from 'node:path';
import { gitWildmatch } from './GitWildmatch.js';

export interface GitChurnPathspec {
  readonly needsAttributes: boolean;
  readonly requiresWholeHistory: boolean;
  matches(filename: Buffer): boolean;
}
interface Magic {
  literal: boolean;
  glob: boolean;
  icase: boolean;
  exclude: boolean;
  prefix: number;
  top: boolean;
  attributes: boolean;
}
const bytes = (value: string) => Buffer.from(value).toString('latin1');
const asciiLower = (value: string) => value.replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase());
function envFlag(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name];
  if (value === undefined) return false;
  if (/^(?:true|yes|on|1)$/i.test(value)) return true;
  if (/^(?:false|no|off|0|)$/i.test(value)) return false;
  const numeric = /^[+-]?(?:0x[0-9a-f]+|0[0-7]*|[1-9]\d*)(?:[kmg])?$/i.exec(value);
  if (numeric) return /[1-9a-f]/i.test(value.replace(/^[+-]?0x/i, '').replace(/[kmg]$/i, ''));
  throw new Error(`Invalid Git boolean ${name}`);
}
function applyMagic(magic: Magic, word: string): void {
  switch (word) {
    case 'top': {
      magic.top = true;
      break;
    }
    case 'attr': {
      magic.attributes = true;
      break;
    }
    case '': {
      break;
    }
    case 'literal': {
      magic.literal = true;
      magic.glob = false;
      break;
    }
    case 'glob': {
      magic.glob = true;
      magic.literal = false;
      break;
    }
    case 'icase': {
      magic.icase = true;
      break;
    }
    case 'exclude': {
      magic.exclude = true;
      break;
    }
    default: {
      if (/^prefix:[+-]?\d+$/.test(word)) magic.prefix = Number(word.slice(7));
      else if (word.startsWith('attr:')) magic.attributes = true;
      else throw new Error(`Unsupported Git pathspec magic: ${word}`);
    }
  }
}
function longMagic(input: string): { words: string[]; pattern: string } {
  const words: string[] = [];
  let start = 2;
  let cursor = 2;
  while (cursor < input.length) {
    if (input[cursor] === '\\' && cursor + 1 < input.length) {
      cursor += 2;
      continue;
    }
    if (input[cursor] === ',' || input[cursor] === ')') {
      words.push(input.slice(start, cursor));
      if (input[cursor] === ')') return { words, pattern: input.slice(cursor + 1) };
      start = cursor + 1;
    }
    cursor++;
  }
  throw new Error('Unterminated Git pathspec magic');
}

function stripMagic(input: string, magic: Magic): string {
  if (!input.startsWith(':')) return input;
  if (input === ':') return '';
  if (input.startsWith(':(')) {
    const parsed = longMagic(input);
    const words = new Set(parsed.words);
    if (words.has('literal') && words.has('glob'))
      throw new Error('Incompatible Git pathspec magic');
    for (const word of parsed.words) applyMagic(magic, word);
    return parsed.pattern;
  }
  let cursor = 1;
  while (input[cursor] === '/' || input[cursor] === '!' || input[cursor] === '^') {
    if (input[cursor] === '/') magic.top = true;
    else magic.exclude = true;
    cursor++;
  }
  if (input[cursor] === ':') cursor++;
  return input.slice(cursor);
}
function normalizePattern(pattern: string, magic: Magic): string {
  if (magic.top || magic.prefix >= 0) return bytes(pattern);
  if (path.posix.isAbsolute(pattern))
    throw new Error('Absolute Git pathspec outside bare repository');
  const normalized = path.posix.normalize(pattern);
  if (normalized === '..' || normalized.startsWith('../'))
    throw new Error('Git pathspec outside repository');
  return normalized === '.' || normalized === './' ? '' : bytes(normalized);
}
/** Each input retains its original, independent Git pathspec (including exclusions). */
export function churnPathspec(
  input: string,
  env: NodeJS.ProcessEnv = process.env,
): GitChurnPathspec {
  const literalEnvironment = envFlag(env, 'GIT_LITERAL_PATHSPECS');
  const globEnvironment = envFlag(env, 'GIT_GLOB_PATHSPECS');
  const noGlobEnvironment = envFlag(env, 'GIT_NOGLOB_PATHSPECS');
  if (
    (globEnvironment && noGlobEnvironment) ||
    (literalEnvironment && (globEnvironment || envFlag(env, 'GIT_ICASE_PATHSPECS')))
  )
    throw new Error('Incompatible Git pathspec environments');
  const magic: Magic = {
    literal: literalEnvironment || noGlobEnvironment,
    glob: globEnvironment,
    icase: envFlag(env, 'GIT_ICASE_PATHSPECS'),
    exclude: false,
    prefix: -1,
    top: false,
    attributes: false,
  };
  if (input === '') throw new Error('Empty Git pathspec');
  let pattern = normalizePattern(literalEnvironment ? input : stripMagic(input, magic), magic);
  if (magic.prefix > pattern.length) throw new Error('Invalid Git pathspec prefix');
  const originalPattern = pattern;
  if (magic.icase) pattern = asciiLower(pattern);
  const wildcardPattern = magic.icase
    ? pattern.replaceAll('[:upper:]', '[:alpha:]').replaceAll('[:lower:]', '[:alpha:]')
    : pattern;
  const wildcard = magic.literal ? undefined : gitWildmatch(wildcardPattern, magic.glob);
  return {
    needsAttributes: magic.attributes,
    requiresWholeHistory: magic.exclude || input === ':',
    matches(filename) {
      if (magic.attributes)
        throw new Error('Attribute pathspec matching belongs to the native Git history filter');
      const prefixMatches =
        !magic.icase ||
        magic.prefix <= 0 ||
        filename.subarray(0, magic.prefix).toString('latin1') ===
          originalPattern.slice(0, magic.prefix);
      const name = magic.icase
        ? asciiLower(filename.toString('latin1'))
        : filename.toString('latin1');
      const inPath =
        prefixMatches &&
        (pattern === '' ||
          name === pattern ||
          name.startsWith(pattern.endsWith('/') ? pattern : `${pattern}/`) ||
          (wildcard?.(name) ?? false));
      return magic.exclude ? !inPath : inPath;
    },
  };
}
