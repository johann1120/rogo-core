import { z } from 'zod';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { CustomerReleaseRefused, getCustomerReleases } from './CustomerReleases.js';
import { GITHUB_RELEASE_SOURCE } from './sources.js';

const deployment = z.object({
  action: z.literal('created'),
  repository: z.object({ full_name: z.string().regex(/^[\w.-]+\/[\w.-]+$/) }),
  deployment: z.object({
    sha: z.string().regex(/^[a-f0-9]{40}$/),
    environment: z.string().min(1),
    production_environment: z.literal(true),
  }),
  deployment_status: z.object({ state: z.literal('success'), environment: z.string().min(1) }),
});

export async function githubDeployment(payload: unknown, targets: string | undefined) {
  if (!targets) return;
  const parsed = deployment.safeParse(payload);
  if (!parsed.success) return;
  const { repository, deployment: release, deployment_status: status } = parsed.data;
  if (release.environment !== status.environment) return;
  const target = `${repository.full_name}@${release.environment}`;
  if (!targets.split(',').some((entry) => entry.trim() === target)) return;
  const found = await getRepositoryService().findByGithubFullName(repository.full_name);
  if (!found) return;
  try {
    await getCustomerReleases().mark({
      repositoryId: found.id,
      commit: release.sha,
      source: GITHUB_RELEASE_SOURCE.id,
      by: 'github:deployment_status',
    });
  } catch (error) {
    if (!(error instanceof CustomerReleaseRefused && error.reason === 'unknown_commit'))
      throw error;
  }
}
