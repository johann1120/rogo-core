// GitHub URL → { owner, repo }. Pure: shared by the GitHub integrator and the
// interactive-ticket deep links, so it lives in core rather than in either.

// Extract { owner, repo } from an https or ssh GitHub URL. Linear regex —
// bounded `[^/]+` classes, no backtracking.
export function parseGitHubSlug(repoUrl: string): { owner: string; repo: string } {
  const normalised = repoUrl.replace('git@github.com:', 'https://github.com/');
  const match = /github\.com\/([^/]+)\/([^/]+)/.exec(normalised);
  if (!match?.[1] || !match[2]) {
    throw new Error(`Cannot parse GitHub owner/repo from "${repoUrl}"`);
  }
  const owner = match[1];
  const repo = match[2].endsWith('.git') ? match[2].slice(0, -4) : match[2];
  return { owner, repo };
}
