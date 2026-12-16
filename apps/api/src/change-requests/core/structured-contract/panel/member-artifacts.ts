// Where a panel member's documents go (_plans/review-panels.md 3.7, "Members have
// no side effects"): into its own step folder, never where the step's one output
// goes. A design reviewer renders `design/review.md`, the final reviewer
// `final-review.md` at the CR docs root — CR-wide paths the consolidator writes
// and every reader reads as the step's. Two members writing them would overwrite
// each other and the consolidator, and the reconciler, the gate trail and the
// next producer would read a member's verdict as the gate's.
//
// So every document a member renders outside its step folder is moved into it,
// before anything is written: the record's `documents`, the commit's paths and
// the produced-document row all name the moved path, which is unique to the
// member and the cycle, so it stays readable after the CR closes. A document
// already inside the folder stays where it is.
//
// The moved file keeps its own name — `steps/<member>/cycle-<n>/review.md`, the
// name a single run's step-folder copy of the same document has. Where that name
// is taken (a file the step folder already holds, such as `result.json` or
// `output.md`, or another document of the same run), the path below the CR docs
// folder names it instead, its slashes as dashes (`planning-review.md`).
//
// Pure: paths in, paths out.

import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import {
  crDocsDirRel,
  INSTRUCTIONS_MD,
  MARKER_FILES,
  OUTPUT_MD,
  OVERRIDE_MD,
  REJECTION_MD,
  RESULT_JSON,
  RESULT_MD,
  stepDirRel,
} from '../../deliverables/layout.js';

// The files a step folder holds besides the documents: its outcome, its brief,
// its output and its end markers.
const STEP_FOLDER_FILES: ReadonlySet<string> = new Set([
  RESULT_MD,
  RESULT_JSON,
  INSTRUCTIONS_MD,
  OUTPUT_MD,
  REJECTION_MD,
  OVERRIDE_MD,
  ...MARKER_FILES,
]);

export interface MemberStepFolder {
  crNumber: number;
  crSlug: string;
  // The member's own step key: `<stepId>~m<k>/cycle-<n>`.
  stepKey: string;
}

export function memberArtifacts(
  artifacts: readonly AgentArtifact[],
  at: MemberStepFolder,
): AgentArtifact[] {
  const folder = stepDirRel(at.crNumber, at.crSlug, at.stepKey);
  const docsDir = `${crDocsDirRel(at.crNumber, at.crSlug)}/`;
  const inFolder = (relativePath: string): boolean => relativePath.startsWith(`${folder}/`);
  // Names already taken in the folder by the documents that stay there.
  const taken = new Set<string>(
    artifacts.filter((a) => inFolder(a.relativePath)).map((a) => a.relativePath),
  );
  return artifacts.map((artifact) => {
    if (inFolder(artifact.relativePath)) return artifact;
    const relativePath = `${folder}/${nameFor(artifact.relativePath, docsDir, folder, taken)}`;
    taken.add(relativePath);
    return { ...artifact, relativePath };
  });
}

function nameFor(
  relativePath: string,
  docsDir: string,
  folder: string,
  taken: ReadonlySet<string>,
): string {
  const base = relativePath.slice(relativePath.lastIndexOf('/') + 1);
  if (!STEP_FOLDER_FILES.has(base) && !taken.has(`${folder}/${base}`)) return base;
  const below = relativePath.startsWith(docsDir)
    ? relativePath.slice(docsDir.length)
    : relativePath;
  const flat = below.replaceAll('/', '-');
  if (!STEP_FOLDER_FILES.has(flat) && !taken.has(`${folder}/${flat}`)) return flat;
  // Still taken: number it, the first free one.
  for (let n = 2; ; n += 1) {
    const numbered = `${String(n)}-${flat}`;
    if (!taken.has(`${folder}/${numbered}`)) return numbered;
  }
}
