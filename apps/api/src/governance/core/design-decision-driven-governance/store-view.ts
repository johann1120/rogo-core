// The decisions a branch sees, read from the CR store (_plans/one-cr-store.md, 9.6). The store
// keeps every revision of the repository's decision files: a change request's writes on its branch,
// and the files as the repository held them at a commit, imported there. A branch sees what its
// base had — per decision, the newest revision landed at a commit its base has (that commit or one
// of its ancestors) — and its own writes over it, as its own file shadows its base's. Another open
// change request's writes are on its branch only, so no other branch sees them; a decision landed
// after this branch's base is not there yet, as it is not in its base.
//
// Importing a commit: its decision files, each the store did not already hold there (new, or other
// bytes than what landed at a commit it has), landed at it — the existing set the first time, a
// merged change request's or a person's edit once a branch is based on the merge.

import type {
  CrDecisionFile,
  CrDecisionRevision,
  ICrDecisions,
} from '../../../change-requests/core/ports/CrStore.port.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import type { DecisionSource } from './compile.js';
import { DECISIONS_DIR, decisionIdOf, decisionPath } from './render.js';

// The decision files a branch at `base` sees, by path: for each decision, the change request's own
// newest write, else the newest revision landed at a commit `landedVisible` says the base has.
export function decisionSourcesAt(
  revisions: readonly CrDecisionRevision[],
  at: { readonly changeRequestId: string | null; readonly landedVisible: (sha: string) => boolean },
): DecisionSource[] {
  const own = new Map<string, CrDecisionRevision>();
  const landed = new Map<string, CrDecisionRevision>();
  for (const revision of [...revisions].toSorted((a, b) => a.seq - b.seq)) {
    if (revision.landedSha === null) {
      if (at.changeRequestId !== null && revision.changeRequestId === at.changeRequestId) {
        own.set(revision.decisionId, revision);
      }
    } else if (at.landedVisible(revision.landedSha)) {
      landed.set(revision.decisionId, revision);
    }
  }
  const ids = new Set([...landed.keys(), ...own.keys()]);
  return [...ids]
    .toSorted((a, b) => a.localeCompare(b))
    .flatMap((id) => {
      const revision = own.get(id) ?? landed.get(id);
      return revision === undefined
        ? []
        : [{ sourceFile: decisionPath(id), raw: revision.content }];
    });
}

// The files read at a commit that the store's view there does not hold: new decisions, and ones
// with other bytes.
export function filesToLand(
  files: readonly CrDecisionFile[],
  viewAt: readonly DecisionSource[],
): CrDecisionFile[] {
  const held = new Map(viewAt.map((source) => [source.sourceFile, source.raw]));
  return files.filter((file) => held.get(decisionPath(file.decisionId)) !== file.content);
}

export type DecisionGit = Pick<IGitService, 'mergeBase' | 'listFilesAtSha' | 'readFileAtSha'>;

// Whether a revision landed at `sha` is in `base`: the commit itself or one of its ancestors (the
// merge base of the two is `sha`). Remembered per pair: ancestry never changes.
export class LandedAncestry {
  private readonly known = new Map<string, boolean>();

  constructor(
    private readonly git: Pick<IGitService, 'mergeBase'>,
    private readonly repositoryId: string,
  ) {}

  async resolve(base: string, shas: Iterable<string>): Promise<(sha: string) => boolean> {
    const answers = new Map<string, boolean>();
    for (const sha of new Set(shas)) {
      const key = `${sha}..${base}`;
      let answer = this.known.get(key);
      if (answer === undefined) {
        answer = sha === base || (await this.git.mergeBase(this.repositoryId, sha, base)) === sha;
        this.known.set(key, answer);
      }
      answers.set(sha, answer);
    }
    return (sha) => answers.get(sha) === true;
  }
}

// The repository's decision files at `sha` imported into the store, once per sha: what the store
// did not hold there landed at it. How many revisions it landed.
export async function importDecisionsAt(
  deps: {
    readonly decisions: ICrDecisions;
    readonly git: DecisionGit;
    readonly ancestry?: LandedAncestry;
  },
  repositoryId: string,
  sha: string,
): Promise<number> {
  if (await deps.decisions.imported(repositoryId, sha)) return 0;
  const files: CrDecisionFile[] = [];
  const paths = await deps.git.listFilesAtSha(repositoryId, sha, DECISIONS_DIR);
  for (const path of paths.toSorted((a, b) => a.localeCompare(b))) {
    const name = decisionIdOf(path);
    if (name === null) continue;
    const content = await deps.git.readFileAtSha(repositoryId, sha, path);
    if (content !== null) files.push({ decisionId: name, content });
  }
  const revisions = await deps.decisions.revisions(repositoryId);
  const ancestry = deps.ancestry ?? new LandedAncestry(deps.git, repositoryId);
  const visible = await ancestry.resolve(
    sha,
    revisions.flatMap((revision) => (revision.landedSha === null ? [] : [revision.landedSha])),
  );
  const viewAt = decisionSourcesAt(revisions, { changeRequestId: null, landedVisible: visible });
  return await deps.decisions.land(repositoryId, sha, filesToLand(files, viewAt));
}

// The one-time import of a repository's existing `_rogo/decisions/` set (9.6): its files at its
// default branch's head, landed there — `pnpm --filter @rogo/api decisions:import`, once per box
// (a branch based on an older commit imports its own base on its first read). Safe to repeat: a
// head imported already lands nothing. The sha imported at, null when the branch has no head.
export async function importRepositoryDecisions(
  deps: {
    readonly decisions: ICrDecisions;
    readonly git: DecisionGit & Pick<IGitService, 'headSha' | 'ensureBareClone'>;
  },
  repository: { readonly id: string; readonly repoUrl: string; readonly defaultBranch: string },
): Promise<{ sha: string | null; landed: number }> {
  await deps.git.ensureBareClone(repository.id, repository.repoUrl);
  const sha =
    (await deps.git.headSha(repository.id, `origin/${repository.defaultBranch}`)) ??
    (await deps.git.headSha(repository.id, repository.defaultBranch));
  if (sha === null) return { sha: null, landed: 0 };
  return { sha, landed: await importDecisionsAt(deps, repository.id, sha) };
}
