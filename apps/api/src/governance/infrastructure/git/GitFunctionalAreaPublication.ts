import type { MapProposal } from '@rogo/api-schemas';
import type { IRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { canonicalJson, shortDigest } from '../../../shared/core/domain/content-digest.js';
import { nameBasedUuid } from '../../../shared/core/domain/name-based-uuid.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import { compileAreaIndexFromFiles } from '../../core/code-map-driven-governance/area-map.js';
import { publicationProposal } from '../../core/code-map-driven-governance/functional-area-publication.js';
import type { IFunctionalAreaStore } from '../../core/code-map-driven-governance/functional-area-store.js';
import { definitionsOf } from '../../core/code-map-driven-governance/hierarchy.js';
import { isInvalid } from '../../core/code-map-driven-governance/labels.js';
import { promoteMapProposals } from '../../core/code-map-driven-governance/promote-map.js';
import type {
  FunctionalAreaPublicationInput,
  FunctionalAreaPublicationResult,
  IFunctionalAreaPublication,
} from '../../core/ports/FunctionalAreaPublication.port.js';
import { getGovernanceLog } from '../../core/ports/GovernanceLog.port.js';

export class GitFunctionalAreaPublication implements IFunctionalAreaPublication {
  constructor(
    private readonly deps: {
      git: IGitService;
      repositories: IRepositoryService;
      maps: IFunctionalAreaStore;
    },
  ) {}
  async publish(input: FunctionalAreaPublicationInput): Promise<FunctionalAreaPublicationResult> {
    const repo = await this.deps.repositories.findById(input.repositoryId);
    if (repo === null) throw new Error('Repository not found');
    const proposal = publicationProposal(input);
    let lastFailure: unknown;
    // Each attempt re-reads origin, re-renders a field patch and uses a fresh ephemeral branch.
    // A non-fast-forward push never forces a remote update or reuses its stale rendered tree.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await this.deps.git.ensureBareClone(repo.id, repo.repoUrl);
      const expectedHead = await this.requiredHead(repo.id, repo.defaultBranch);
      const rendered = await this.render(repo, input, proposal);
      if ((await this.deps.git.headSha(repo.id, `origin/${repo.defaultBranch}`)) !== expectedHead)
        continue;
      if (rendered === null) return this.confirm(input);
      const token = canonicalJson({ repositoryId: repo.id, opId: input.opId, attempt });
      const worktreeId = nameBasedUuid('rogo:product-area-publication\0', token);
      const branch = `rogo/area-sync-${shortDigest(token, 24)}`;
      try {
        // A previous crash may have left only this operation's disposable worktree behind.
        await this.deps.git.removeWorktree(repo.id, worktreeId, branch);
        const worktree = await this.deps.git.createWorktree(
          repo.id,
          worktreeId,
          branch,
          repo.defaultBranch,
        );
        if ((await this.deps.git.worktreeHead(repo.id, worktreeId)) !== expectedHead)
          throw new Error('Repository default branch moved between rendering and checkout');
        for (const artifact of rendered.artifacts)
          await this.deps.git.writeFile(worktree.path, artifact.relativePath, artifact.content);
        const message = `Update functional area ${input.definition.id}`;
        const commit = await this.deps.git.commitAll(worktree.path, message, {
          repoId: repo.id,
          expectedBranch: branch,
          paths: rendered.artifacts.map((artifact) => artifact.relativePath),
        });
        if (commit.sha === null) throw new Error('Functional-area publication has no commit');
        // Publish this one commit straight from its ephemeral branch. Advancing a local copy of
        // default first would leave it diverged after a refused push and poison the next retry.
        await this.deps.git.pushBranch(repo.id, repo.repoUrl, repo.defaultBranch, {
          sha: commit.sha,
        });
        return await this.confirm(input);
      } catch (error) {
        lastFailure = error;
        getGovernanceLog().warn(
          { repositoryId: repo.id, opId: input.opId, attempt, err: error },
          'code_map.publication.retry',
        );
      } finally {
        await this.deps.git.removeWorktree(repo.id, worktreeId, branch);
      }
    }
    throw new Error('Code-map publication failed after rereading the default branch', {
      cause: lastFailure,
    });
  }
  private async requiredHead(repositoryId: string, branch: string): Promise<string> {
    const head = await this.deps.git.headSha(repositoryId, `origin/${branch}`);
    if (head === null) throw new Error('Repository default branch is unavailable');
    return head;
  }
  private async render(
    repo: { id: string; repoUrl: string; defaultBranch: string },
    input: FunctionalAreaPublicationInput,
    proposal: MapProposal,
  ) {
    const files = await this.deps.git.listFilesAtBranch(repo.id, repo.repoUrl, repo.defaultBranch);
    const read = (path: string) =>
      this.deps.git.readFileAtBranch(repo.id, repo.repoUrl, repo.defaultBranch, path);
    const index = await compileAreaIndexFromFiles(files, read);
    if (isInvalid(index)) throw new Error('Cannot publish to an unavailable or invalid code map');
    const existing = definitionsOf(index).find((row) => row.id === input.definition.id);
    if (existing !== undefined) {
      const same =
        existing.name === input.definition.name &&
        existing.purpose === input.definition.purpose &&
        existing.parent === input.definition.parent;
      if (same) return null;
      if (input.kind === 'create')
        throw new Error('Functional area id already exists with another definition');
    } else if (input.kind === 'amend') throw new Error('Functional area disappeared');
    const rendered = await promoteMapProposals({
      crNumber: 0,
      proposals: [proposal],
      index,
      readFile: read,
      startList: true,
    });
    if (rendered.warnings.length > 0 || rendered.artifacts.length === 0)
      throw new Error(`Code-map publication refused: ${rendered.warnings.join('; ')}`);
    // Validate the complete candidate, including unchanged files, before it reaches a branch.
    const changed = new Map(
      rendered.artifacts.map((artifact) => [artifact.relativePath, artifact.content]),
    );
    const candidate = await compileAreaIndexFromFiles(
      [...new Set([...files, ...changed.keys()])],
      async (path) => changed.get(path) ?? (await read(path)),
    );
    if (isInvalid(candidate)) throw new Error('Code-map publication would leave an invalid map');
    return rendered;
  }
  private async confirm(
    input: FunctionalAreaPublicationInput,
  ): Promise<FunctionalAreaPublicationResult> {
    const map = await this.deps.maps.refresh(input.repositoryId);
    const found =
      map === null
        ? undefined
        : definitionsOf(map.index).find((row) => row.id === input.definition.id);
    if (
      map?.headSha == null ||
      isInvalid(map.index) ||
      found?.name !== input.definition.name ||
      found.purpose !== input.definition.purpose ||
      found.parent !== input.definition.parent
    )
      return {
        status: 'pending',
        message: 'Default-branch publication is awaiting a matching published refresh',
      };
    return { status: 'published', revision: map.headSha, definition: input.definition };
  }
}
