const FORBIDDEN_KEYS: readonly RegExp[] = [
  /changeRequest/i,
  /^cr(s?$|[A-Z_])/,
  /^step/i,
  /activity(Type|Record|Id)/i,
  /gate/i,
  /verdict/i,
  /finding/i,
  /^logs?$/i,
  /transcript/i,
  /prompt/i,
  /agent/i,
  /model/i,
  /cost/i,
  /tokens?$/i,
  /(repositor)|(^repos?$)/i,
  /branch/i,
  /commit/i,
  /sha$/i,
  /(^pr([A-Z_]|$))|(pullRequest)/,
  /path$/i,
  /functionalArea/i,
  /customer/i,
  /worktree/i,
  /harness/i,
  /session(Key|Id)/i,
  /(^tool)|(toolName)/i,
  /^input$/i,
  /^stack$/i,
  /^details?$/i,
];

const ALLOWED_KEYS = new Set(['canTalkToAgent']);

const FORBIDDEN_TEXT: readonly (readonly [string, RegExp])[] = [
  ['a commit', /\b[0-9a-f]{40}\b/],
  ['a repository link', /github\.com|gitlab\.com|bitbucket\.org/i],
  ['a pull request', /\/pull\/\d+/],
  ['a branch', /refs\/heads\/|\bcr\/[\w-]+/],
  ['a file path', /\b[\w-]+\/[\w./-]+\.(ts|tsx|js|mjs|json|md|yaml|yml|sql|py|sh)\b/],
  [
    'an activity type',
    /\b(solution_architect|detailed_design|release_planner|local_verification|cr_intake)\b/,
  ],
  ['a model', /\b(claude|gpt-\d|opus|sonnet|codex)\b/i],
  ['a cost', /costUsd|\$\d+\.\d\d/],
  ['an identity', /auth0\||\bsite:[0-9a-f-]{36}:/],
  ['a stack trace', /\n {2,8}at \S[^\n]{0,300}:\d+:\d+|ZodError|PrismaClient/],
];

export interface ForbiddenOptions {
  planted?: readonly string[];
  allowedText?: readonly string[];
}

function textFindings(text: string, at: string, options: ForbiddenOptions): string[] {
  let checked = text;
  for (const allowed of options.allowedText ?? []) checked = checked.replaceAll(allowed, '');
  const found = FORBIDDEN_TEXT.filter(([, pattern]) => pattern.test(checked)).map(
    ([name]) => `${at}: ${name} in ${JSON.stringify(text.slice(0, 120))}`,
  );
  for (const value of options.planted ?? []) {
    if (checked.includes(value)) found.push(`${at}: planted value ${value}`);
  }
  return found;
}

export function forbiddenIn(value: unknown, options: ForbiddenOptions = {}, at = '$'): string[] {
  if (typeof value === 'string') return textFindings(value, at, options);
  if (Array.isArray(value))
    return value.flatMap((entry, index) => forbiddenIn(entry, options, `${at}[${index}]`));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, entry]) => {
    const here = `${at}.${key}`;
    const named =
      !ALLOWED_KEYS.has(key) && FORBIDDEN_KEYS.some((pattern) => pattern.test(key))
        ? [`${here}: field name`]
        : [];
    return [...named, ...textFindings(key, here, options), ...forbiddenIn(entry, options, here)];
  });
}
