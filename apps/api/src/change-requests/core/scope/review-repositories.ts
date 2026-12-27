import { isRecord } from '@rogo/api-schemas/primitives';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import type { GitRunFacts } from '../../../shared/core/ports/run-git.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { intakeIdOfMetadata } from '../timing/intake-timing.js';

export type ReviewFiles = Required<Pick<GitRunFacts, 'readWorking' | 'listWorking'>>;
type ReviewPins = (
  intakeId: string,
  cr: ChangeRequest,
) => Promise<Readonly<Record<string, string>>>;

let pinsOf: ReviewPins | undefined;

export function registerReviewPins(reader?: ReviewPins): void {
  pinsOf = reader;
}

export async function reviewPinsFor(cr: ChangeRequest): Promise<Readonly<Record<string, string>>> {
  const intakeId = intakeIdOfMetadata(cr.metadata);
  if (intakeId && pinsOf) return pinsOf(intakeId, cr);
  const seed = cr.metadata?.['seed'];
  if (
    cr.createdBy !== 'cr-test-seed' ||
    !cr.originKey?.startsWith('seed:') ||
    !isRecord(seed) ||
    !isRecord(seed['reviewPins'])
  )
    return {};
  const org = getOrgDirectory();
  const customer = await org.customerOfRepository(cr.repositoryId);
  if (!customer) return {};
  const pins = new Map<string, string>();
  for (const [id, sha] of Object.entries(seed['reviewPins'])) {
    if (
      typeof sha === 'string' &&
      /^[a-f0-9]{40}$/.test(sha) &&
      (await org.customerOfRepository(id)) === customer
    )
      pins.set(id, sha);
  }
  return Object.fromEntries(pins);
}

async function pinnedFiles(cr: ChangeRequest) {
  const files = new Map<string, () => Promise<string | null>>();
  const pins = await reviewPinsFor(cr);
  const used = new Set<string>();
  for (const [id, sha] of Object.entries(pins)) {
    if (id === cr.repositoryId) continue;
    const repo = await getRepositoryService().findById(id);
    if (repo === null) continue;
    const name = repo.name.replaceAll('/', '-');
    const folder = used.has(name) || !name || name === '.' || name === '..' ? id : name;
    used.add(folder);
    const git = getGitService();
    for (const file of await git.listFilesAtSha(id, sha, '')) {
      files.set(`_repositories/${folder}/${file}`, () => git.readFileAtSha(id, sha, file));
    }
  }
  return files;
}

function pinnedSource(crOf: () => Promise<ChangeRequest>) {
  let pinned: ReturnType<typeof pinnedFiles> | undefined;
  const files = () => (pinned ??= crOf().then(pinnedFiles));
  const read = async (path: string) => {
    const siblings = await files();
    return siblings.get(path)?.() ?? null;
  };
  return { files, read };
}
export function pinnedReadFor(changeRequestId: string) {
  return pinnedSource(async () => {
    const cr = await getChangeRequestService().findById(changeRequestId);
    if (!cr) throw new Error('Missing review source');
    return cr;
  }).read;
}

export function reviewFilesOf(
  crOf: () => Promise<ChangeRequest>,
  working: ReviewFiles,
): ReviewFiles {
  const { files, read } = pinnedSource(crOf);
  return {
    listWorking: async () => {
      const [local, siblings] = await Promise.all([working.listWorking(), files()]);
      return [...local, ...siblings.keys()].toSorted((a, b) => a.localeCompare(b));
    },
    readWorking: async (path) => {
      if (path.startsWith('_repositories/')) return read(path);
      return working.readWorking(path);
    },
  };
}
