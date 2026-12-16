// cr:test seeds — is a seed still valid for the code that is running now?
//
// hard  — the seed answers a different question than the pipeline would ask
//         today: the step table, the scenario, the shared contract machinery
//         or a contained activity's contract changed. Instantiating it would
//         feed later steps a payload nobody validates any more. Refused.
// soft  — the seed's content was produced by something that has since moved
//         (a prompt, a model, the target's code map, the target branch). Still
//         structurally valid; the run says so and carries the drift.
// fresh — nothing moved.

import type { SeedExecution, SeedFingerprints, SeedManifest } from './manifest.js';

export type SeedClass = 'fresh' | 'soft' | 'hard';

export interface CurrentState {
  fingerprints: SeedFingerprints;
  // What the scenario's agents would run on now, per contained activity type.
  execution: SeedExecution;
  // The target branch's tip now; null when unknown.
  targetBranchSha: string | null;
  // False when the repository the seed names is no longer registered — the
  // seed cannot be instantiated at all, whatever else still matches.
  repositoryResolved: boolean;
}

export interface SeedClassification {
  class: SeedClass;
  hard: string[];
  soft: string[];
}

function hardReasons(manifest: SeedManifest, now: SeedFingerprints): string[] {
  const was = manifest.fingerprints;
  const out: string[] = [];
  if (was.definition !== now.definition) out.push('pipeline definition (step table) changed');
  if (was.scenario !== now.scenario) out.push(`scenario file "${manifest.scenario}" changed`);
  if (was.shared !== now.shared) out.push('shared contract/deliverable/pipeline source changed');
  for (const [activityType, fp] of Object.entries(was.perActivity)) {
    // eslint-disable-next-line security/detect-object-injection -- keys come from the manifest we wrote
    const cur = now.perActivity[activityType];
    if (cur === undefined) out.push(`activity "${activityType}" no longer has a prompt/contract`);
    else if (fp.contract !== cur.contract) out.push(`contract for "${activityType}" changed`);
  }
  return out;
}

function softReasons(manifest: SeedManifest, current: CurrentState): string[] {
  const was = manifest.fingerprints;
  const now = current.fingerprints;
  const out: string[] = [];
  for (const [activityType, fp] of Object.entries(was.perActivity)) {
    // eslint-disable-next-line security/detect-object-injection -- keys come from the manifest we wrote
    const cur = now.perActivity[activityType];
    if (cur !== undefined && fp.prompt !== cur.prompt) {
      out.push(`prompt for "${activityType}" changed`);
    }
  }
  if (was.target.codeMap !== now.target.codeMap)
    out.push('target repo code map (_rogo/**) changed');
  const { baseSha, targetBranch } = manifest.repository;
  if (current.targetBranchSha !== null && current.targetBranchSha !== baseSha) {
    out.push(
      `target branch ${targetBranch} moved: ${baseSha.slice(0, 7)} → ${current.targetBranchSha.slice(0, 7)}`,
    );
  }
  for (const [activityType, exec] of Object.entries(manifest.execution)) {
    // eslint-disable-next-line security/detect-object-injection -- keys come from the manifest we wrote
    const cur = current.execution[activityType];
    if (cur === undefined) continue;
    if (cur.harness !== exec.harness || cur.model !== exec.model) {
      out.push(
        `"${activityType}" ran on ${exec.harness ?? '?'}/${exec.model ?? '?'}, would run on ${cur.harness ?? '?'}/${cur.model ?? '?'}`,
      );
    }
  }
  return out;
}

export function classifySeed(manifest: SeedManifest, current: CurrentState): SeedClassification {
  const hard = hardReasons(manifest, current.fingerprints);
  if (!current.repositoryResolved) {
    hard.unshift(`repository "${manifest.repository.name}" is not registered any more`);
  }
  const soft = softReasons(manifest, current);
  let cls: SeedClass = 'fresh';
  if (soft.length > 0) cls = 'soft';
  if (hard.length > 0) cls = 'hard';
  return { class: cls, hard, soft };
}
