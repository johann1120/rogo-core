// Schema issues as text (_plans/one-citation-reader-and-shared-helpers.md, 6.4): the one reader of
// a schema issue's path and message, and the text every refusal, warning and problem list is built
// from. Each caller names its own separator, cap and root label, because the text a model or a
// person was shown stays byte-identical (test/fixtures/byte-identity/issue-text.json pins every
// caller). A zod `ZodError`, or its `issues`, is read as it is; no zod import is needed.

/** A schema issue as far as this reader needs it: zod's issue is one. */
export interface SchemaIssueLike {
  readonly path: readonly PropertyKey[];
  readonly message: string;
}

/** Issues, or what holds them (a `ZodError`). */
export type SchemaIssues =
  | readonly SchemaIssueLike[]
  | { readonly issues: readonly SchemaIssueLike[] };

/** What an issue whose path reads as nothing is labelled, unless the caller names its own. */
export const SCHEMA_ISSUE_ROOT = '(root)';

export interface SchemaIssuePathOptions {
  /**
   * The label of an issue whose path reads as nothing: the root (and a single empty key).
   * Default `(root)`. Not read under `under`.
   */
  readonly root?: string;
  /** The key the checked value sits under: `title` reads `<under>.title`, the root `<under>`. */
  readonly under?: string;
}

export interface SchemaIssueLineOptions extends SchemaIssuePathOptions {
  /** At most this many issues (a whole number, 0 or more), in order; every one when absent. */
  readonly cap?: number;
  /** Written before each issue's `path: message`. */
  readonly prefix?: string;
}

export interface SchemaIssueTextOptions extends SchemaIssueLineOptions {
  /** Written between two issues. */
  readonly separator: string;
  /**
   * The text written after the named issues when `cap` left some out, given how many. Absent: the
   * text ends at the last named issue.
   */
  readonly more?: (unnamed: number) => string;
}

function listOf(issues: SchemaIssues): readonly SchemaIssueLike[] {
  return 'issues' in issues ? issues.issues : issues;
}

/**
 * An issue's path as text: its keys, each as `String` writes it, joined with `.`. A path that reads
 * as nothing reads as `root`; under `under`, the keys follow it (`notes.title`, the root `notes`).
 */
export function schemaIssuePath(
  issue: Pick<SchemaIssueLike, 'path'>,
  options: SchemaIssuePathOptions = {},
): string {
  const keys = issue.path.map(String);
  if (options.under !== undefined) return [options.under, ...keys].join('.');
  const joined = keys.join('.');
  return joined === '' ? (options.root ?? SCHEMA_ISSUE_ROOT) : joined;
}

/**
 * The shared issue reader: each issue's path (`schemaIssuePath`) and message, in order. A caller
 * that keeps issues as records (`{ field, message }`, `{ path, code }`) builds them from this.
 */
export function schemaIssueList(
  issues: SchemaIssues,
  options: SchemaIssuePathOptions = {},
): { path: string; message: string }[] {
  return listOf(issues).map((issue) => ({
    path: schemaIssuePath(issue, options),
    message: issue.message,
  }));
}

/** Each issue as `<prefix><path>: <message>`, at most `cap` of them, in order. */
export function schemaIssueLines(
  issues: SchemaIssues,
  options: SchemaIssueLineOptions = {},
): string[] {
  const all = listOf(issues);
  const named = options.cap === undefined ? all : all.slice(0, options.cap);
  const prefix = options.prefix ?? '';
  return named.map((issue) => `${prefix}${schemaIssuePath(issue, options)}: ${issue.message}`);
}

/**
 * The issues as one text: `schemaIssueLines` joined with `separator`, then `more` when the cap
 * left any out. No issues: the empty text.
 */
export function schemaIssuesOf(issues: SchemaIssues, options: SchemaIssueTextOptions): string {
  const lines = schemaIssueLines(issues, options);
  const unnamed = listOf(issues).length - lines.length;
  const text = lines.join(options.separator);
  return unnamed > 0 && options.more !== undefined ? `${text}${options.more(unnamed)}` : text;
}
