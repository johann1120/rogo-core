// K1 — `pnpm triage <crId>` CLI. A thin HTTP client of GET /api/debug/triage/:crId
// (the read-only on-call triage endpoint), printing the verdict up top and the
// evidence bundle below. Read-only — like the MCP sidecar, it never touches app
// state. Reads ONLY its own env (ROGO_API_URL / ROGO_API_TOKEN), never ../src/env.
//
//   pnpm --filter @rogo/api triage <crId>
//   ROGO_API_URL=http://localhost:4600 pnpm --filter @rogo/api triage <crId>

const API = process.env['ROGO_API_URL'] ?? 'http://localhost:4500';
const API_TOKEN = process.env['ROGO_API_TOKEN'];

interface Verdict {
  severity: string;
  suspectedComponent: string;
  summary: string;
  suggestedRemediation: string;
  confidence: string;
  evidence: string[];
  source: string;
}

async function main(): Promise<void> {
  const crId = process.argv[2];
  if (!crId) {
    console.error('usage: pnpm --filter @rogo/api triage <crId>');
    process.exit(1);
  }

  const headers: Record<string, string> = API_TOKEN ? { authorization: `Bearer ${API_TOKEN}` } : {};
  let res: Response;
  try {
    res = await fetch(`${API}/api/debug/triage/${crId}`, { headers });
  } catch (error) {
    console.error(`Failed to reach the API at ${API}: ${String(error)}`);
    process.exit(1);
  }
  if (!res.ok) {
    console.error(`Triage failed: ${String(res.status)} ${res.statusText}`);
    console.error(await res.text());
    process.exit(1);
  }

  const body = (await res.json()) as { data?: { verdict?: Verdict; evidence?: unknown } };
  const verdict = body.data?.verdict;
  if (!verdict) {
    console.error('Unexpected response shape:');
    console.error(JSON.stringify(body, null, 2));
    process.exit(1);
  }

  console.log(`\n━━ triage: CR ${crId} ━━`);
  console.log(
    `severity:   ${verdict.severity.toUpperCase()} (confidence ${verdict.confidence}, via ${verdict.source})`,
  );
  console.log(`component:  ${verdict.suspectedComponent}`);
  console.log(`summary:    ${verdict.summary}`);
  console.log(`remediation:${verdict.suggestedRemediation}`);
  console.log(`\nevidence:`);
  for (const e of verdict.evidence) console.log(`  • ${e}`);
  console.log(`\n── full evidence bundle ──`);
  console.log(JSON.stringify(body.data?.evidence, null, 2));
}

await main();
