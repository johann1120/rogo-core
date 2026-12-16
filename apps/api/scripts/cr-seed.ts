// cr:test seeds — the two operator commands (_plans/cr-test-seeds.md):
//
//   pnpm cr:seed list                  # every seed: repo/scenario@step, captured, from CR-n,
//                                      # fresh | soft (why) | hard (why); exit 1 if any is hard
//   pnpm cr:seed rm <scenario>@<step> [--repo <repo>]
//
// Creating seeds is `pnpm cr:test -- --seed`; using one is `--from <step>`.
// Runs inside the api container (docker compose exec) like cr:test.

import { parseArgs } from 'node:util';

import { parseSeedRef } from '../src/change-requests/core/seeds/manifest.js';

interface Listing {
  ref: { repo: string; scenario: string; step: string };
  dir: string;
  manifest: {
    capturedAt: string;
    capturedFrom: { crNumber: number };
    boundaryStepIndex: number;
    quality?: { judge: { model: string; verdict: string } };
  } | null;
  classification: { class: 'fresh' | 'soft' | 'hard'; hard: string[]; soft: string[] };
}

const envApiBase = process.env['ROGO_API_URL'];
const API_BASE =
  envApiBase === undefined || envApiBase === '' ? 'http://localhost:4500/api' : envApiBase;

async function api<T>(route: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${route}`, {
    headers: { 'content-type': 'application/json' },
    ...init,
  });
  if (!res.ok)
    throw new Error(
      `${init?.method ?? 'GET'} ${route} → ${String(res.status)}: ${await res.text()}`,
    );
  return (await res.json()) as T;
}

const { values, positionals } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: { repo: { type: 'string' } },
  allowPositionals: true,
});

const command = positionals[0];

if (command === 'list') {
  const { data } = await api<{ data: Listing[] }>('/dev/seeds');
  if (data.length === 0) {
    console.log('no seeds — run a scenario with `pnpm cr:test -- --scenario <repo>/<name> --seed`');
    process.exit(0);
  }
  let anyHard = false;
  for (const s of data) {
    const name = `${s.ref.repo}/${s.ref.scenario}@${s.ref.step}`;
    let from = '(manifest unreadable)';
    if (s.manifest !== null) {
      const when = s.manifest.capturedAt.slice(0, 16).replace('T', ' ');
      from = `captured ${when} from CR-${String(s.manifest.capturedFrom.crNumber)}`;
      if (s.manifest.quality) {
        from += `, judge ${s.manifest.quality.judge.model}: ${s.manifest.quality.judge.verdict}`;
      }
    }
    console.log(`${name.padEnd(56)} ${s.classification.class.padEnd(6)} ${from}`);
    for (const line of s.classification.hard) console.log(`    hard: ${line}`);
    for (const line of s.classification.soft) console.log(`    soft: ${line}`);
    if (s.classification.class === 'hard') anyHard = true;
  }
  process.exit(anyHard ? 1 : 0);
}

if (command === 'rm') {
  const raw = positionals[1];
  if (raw === undefined) {
    console.error('usage: pnpm cr:seed rm <scenario>@<step> [--repo <repo>]');
    process.exit(2);
  }
  const ref = parseSeedRef(raw);
  let repo = values.repo;
  if (repo === undefined) {
    // One repo carries this scenario — say so if it is not exactly one.
    const { data } = await api<{ data: Listing[] }>('/dev/seeds');
    const repos = [
      ...new Set(data.filter((s) => s.ref.scenario === ref.scenario).map((s) => s.ref.repo)),
    ];
    if (repos.length !== 1) {
      console.error(
        repos.length === 0
          ? `no seeds for scenario "${ref.scenario}"`
          : `scenario "${ref.scenario}" has seeds under ${repos.join(', ')} — pass --repo`,
      );
      process.exit(2);
    }
    repo = repos[0];
  }
  await api(`/dev/seeds/${String(repo)}/${ref.scenario}/${ref.step}`, { method: 'DELETE' });
  console.log(`removed ${String(repo)}/${ref.scenario}@${ref.step}`);
  process.exit(0);
}

console.error('usage: pnpm cr:seed list | rm <scenario>@<step> [--repo <repo>]');
process.exit(2);
