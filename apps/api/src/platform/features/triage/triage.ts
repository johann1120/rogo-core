// K1 — the triage ORCHESTRATOR. One entry point that gathers the typed evidence
// bundle and renders the (read-only) verdict, returning the whole report. This is
// the seam an on-demand call (the /api/debug/triage route, the MCP `triage_cr`
// tool, `pnpm triage`) and — once it ships — K4's reliability agent all share.

import { gatherTriageEvidence, type LogFetcher, type TriageEvidence } from './triageEvidence.js';
import { renderTriageVerdict, type TriageVerdict } from './triageVerdict.js';

export interface TriageReport {
  crId: string;
  verdict: TriageVerdict;
  evidence: TriageEvidence;
}

/**
 * Triage one CR: gather evidence across the three spines, render the verdict.
 * Read-only. Throws a structured notFound for an unknown CR (via the evidence
 * gatherer's existence gate). `logFetcher` is injectable for tests.
 */
export async function triageCr(crId: string, logFetcher?: LogFetcher): Promise<TriageReport> {
  const evidence = await gatherTriageEvidence(crId, logFetcher);
  const verdict = await renderTriageVerdict(evidence);
  return { crId, verdict, evidence };
}
