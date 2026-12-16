// Change request intake on a throwaway Request (_plans/initiatives-and-epics/
// detailed-design-stage2.md, chunk 4g; formerly the in-CR request intake):
// files a Request on sample-repo with the text given, starts intake on it with
// the agent `cr_intake` resolves to (a hosted-session agent opens a session; a
// headless one runs its workflow), and prints where to follow it. Nothing is
// approved: the person approves, or `pnpm assess:test` does.
//
//   pnpm assess:run -- --cr "Update the README to mention the new CLI"
//   pnpm assess:run -- --cr "<text>" --repo sample-repo [--title t]
//
// Dev-guarded: `/api/dev/cr-intake` exists only when the API runs with
// NODE_ENV !== 'production'; targets sample-repo/throwaway repos only — NEVER
// rogo-mvp-test.

import { parseArgs } from 'node:util';

import { ensureSampleRepository, type ListedRepository, SAMPLE_REPO } from './sample-repo.js';

const API_BASE = process.env['ROGO_API_URL'] ?? 'http://localhost:4500/api';
const WEB_BASE = process.env['ROGO_WEB_URL'] ?? 'http://localhost:3500';

async function api<T>(route: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${route}`, {
    headers: { 'content-type': 'application/json' },
    ...init,
  });
  if (!res.ok) {
    throw new Error(
      `${init?.method ?? 'GET'} ${route} → ${String(res.status)}: ${await res.text()}`,
    );
  }
  return (await res.json()) as T;
}

// The client, customer and project the repository belongs to.
async function tenantOf(
  repoId: string,
): Promise<{ clientId: string; customerId: string; projectId: string }> {
  const { data: tenants } = await api<{
    data: { clients: { id: string; customers: { id: string }[] }[] };
  }>('/tenants');
  for (const client of tenants.clients) {
    for (const customer of client.customers) {
      const { data: choices } = await api<{
        data: { products: { projects: { id: string; repositories: { id: string }[] }[] }[] };
      }>(`/work-items/choices?customerId=${customer.id}`);
      for (const product of choices.products) {
        const project = product.projects.find((p) => p.repositories.some((r) => r.id === repoId));
        if (project !== undefined) {
          return { clientId: client.id, customerId: customer.id, projectId: project.id };
        }
      }
    }
  }
  throw new Error(`repository ${repoId} is in no project of any customer`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    allowPositionals: true, // tolerate the '--' pnpm forwards
    options: {
      cr: { type: 'string' },
      repo: { type: 'string', default: 'sample-repo' },
      title: { type: 'string' },
    },
  });
  if (values.cr === undefined) {
    console.error(
      'usage: pnpm assess:run -- --cr "<request text>" [--repo sample-repo] [--title t]',
    );
    process.exit(2);
  }
  const listRepositories = async (): Promise<ListedRepository[]> => {
    const { data } = await api<{ data: ListedRepository[] }>('/repositories');
    return data;
  };
  // Local does not seed the fixture: register it when it is missing. It stays
  // for the operator to drive; `tsx scripts/sample-repo.ts remove` takes it away.
  if (values.repo === SAMPLE_REPO) {
    const { owned } = await ensureSampleRepository(listRepositories);
    if (owned)
      console.log(`${SAMPLE_REPO} registered — remove it with: tsx scripts/sample-repo.ts remove`);
  }
  const listed = await listRepositories();
  const repo = listed.find((r) => r.name === values.repo);
  if (repo === undefined) throw new Error(`repository ${values.repo} not found`);
  const tenant = await tenantOf(repo.id);
  const firstLine = values.cr.split('\n')[0] ?? values.cr;
  const { data: workItem } = await api<{ data: { id: string; displayNumber: string } }>(
    '/work-items',
    {
      method: 'POST',
      body: JSON.stringify({
        clientId: tenant.clientId,
        customerId: tenant.customerId,
        kind: 'request',
        title: values.title ?? firstLine.slice(0, 120),
        description: values.cr,
        projectIds: [tenant.projectId],
      }),
    },
  );
  const { data: intake } = await api<{ data: { id: string; mode: string; number: number } }>(
    '/dev/cr-intake/intakes',
    {
      method: 'POST',
      body: JSON.stringify({ customerId: tenant.customerId, workItemId: workItem.id }),
    },
  );
  console.log(`${workItem.displayNumber} filed: ${workItem.id}`);
  console.log(`intake ${String(intake.number)} started (${intake.mode}): ${intake.id}`);
  console.log(
    `work item: ${WEB_BASE}/work-items?customerId=${tenant.customerId}&item=${workItem.displayNumber}`,
  );
  console.log(
    `intake (API): ${API_BASE}/cr-intake/intakes/${intake.id}?customerId=${tenant.customerId}`,
  );
  console.log(
    JSON.stringify({
      verdict: 'STARTED',
      workItemId: workItem.id,
      intakeId: intake.id,
      mode: intake.mode,
    }),
  );
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exit(1);
}
