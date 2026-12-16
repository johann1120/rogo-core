// cr:retro — run a retrospective of a change request's run.
//
//   pnpm cr:retro <cr-number|cr-id> [--type <id>] [--note "…"] [--wait]
//
// The script twin of the Retrospectives page's Run (_plans/cr-retro/run-retrospective-service.md,
// 9.3): it runs a type through the same route — by hand, on the CR's final record or, for an
// unfinished CR, a snapshot taken now — and prints its id. The default type is
// `workflow_improvement@1`; `--type list` lists the types. With `--wait` it polls until the
// retrospective ends (20 minutes at most) and prints its synopsis and findings.
//
// Runs on develop by default and on local with `ROGO_CR_ENV=local`, like every `cr:*`
// (scripts/cr-exec.sh). Bypass stacks only: production has no script path, and there the page is
// the way.

import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type { RunRetrospectivesPageWire, RunRetrospectiveWire } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { resolveCrId } from './cr-timing.js';

const DEFAULT_TYPE = 'workflow_improvement@1';
const WAIT_MS = 20 * 60 * 1000;
const POLL_MS = 10_000;

// The api inside its own container: the same address on every stack.
const API_BASE = `http://127.0.0.1:${process.env['PORT'] ?? '4500'}/api`;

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
  const body = (await res.json()) as { data: T };
  return body.data;
}

function render(retro: RunRetrospectiveWire): string | null {
  if (retro.state === 'queued' || retro.state === 'running') return null;
  if (retro.state === 'failed') return `It did not finish: ${retro.failure ?? 'no reason given'}`;
  const findings = retro.findings.map(
    (f, i) =>
      `  ${String(i + 1)}. [${f.severity}] ${f.title}\n     ${f.category} · ${f.target} · ${f.key ?? '-'} · seen in ${String(f.seenInCrs)} run(s)`,
  );
  const cost = retro.cost?.costUsd == null ? '' : ` ($${retro.cost.costUsd.toFixed(2)})`;
  return [
    `${retro.title}${cost}`,
    retro.synopsis ?? '',
    ...(findings.length > 0 ? ['', 'Findings:', ...findings] : []),
  ].join('\n');
}

const { values, positionals } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: {
    type: { type: 'string', default: DEFAULT_TYPE },
    note: { type: 'string' },
    wait: { type: 'boolean', default: false },
  },
  allowPositionals: true,
});
const target = positionals[0];
if (target === undefined || target === '') {
  console.error('usage: pnpm cr:retro <cr-number|cr-id> [--type <id>|list] [--note "…"] [--wait]');
  process.exit(2);
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env['DATABASE_URL'] ?? '' }),
});
try {
  const crId = await resolveCrId(prisma, target);
  const route = `/change-requests/${crId}/run-retrospectives`;
  if (values.type === 'list') {
    const page = await api<RunRetrospectivesPageWire>(route);
    for (const type of page.types) console.log(`${type.id}\t${type.trigger}\t${type.purpose}`);
  } else {
    const started = await api<RunRetrospectiveWire>(route, {
      method: 'POST',
      body: JSON.stringify({
        typeId: values.type,
        ...(values.note !== undefined && { note: values.note }),
      }),
    });
    const snapshot = started.onSnapshot ? ', on a snapshot' : '';
    console.log(`Running ${started.typeId}: retrospective ${started.id} on ${crId}${snapshot}`);
    if (values.wait) {
      const deadline = Date.now() + WAIT_MS;
      let answer: string | null = null;
      while (answer === null && Date.now() < deadline) {
        await sleep(POLL_MS);
        const page = await api<RunRetrospectivesPageWire>(route);
        const retro = page.retrospectives.find((r) => r.id === started.id);
        answer = retro === undefined ? null : render(retro);
      }
      if (answer === null) {
        console.error('No answer in 20 minutes — is the worker up? (pnpm logs errors)');
        process.exitCode = 1;
      } else {
        console.log(`\n${answer}`);
      }
    }
  }
} catch (error) {
  console.error(errorMessage(error));
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
