// The message a change request lands on its target branch with (_plans/cr-lands-as-one-commit.md
// 2.3). A CR lands as ONE commit — a local squash (`IGitService.squashMerge`) or a GitHub squash
// merge — and this is the one owner of what that commit says; both integrators build it here, and
// the closer's pull request title is its title:
//
//   [CR-12] Payments can be refunded          ← title
//
//   - Phase 1: Refund storage                 ← one line per phase that changed something
//   - Phase 2: Refund API
//
//   Pull request: https://github.com/…/pull/7 ← when there is one
//
// Pure: no port, no clock.

import { oneLine } from '@rogo/api-schemas/primitives';

import type { PhaseRow } from './workflow.js';

export interface LandingCommitInput {
  readonly crNumber: number;
  readonly crTitle: string;
  // One line per phase, in order (`landingPhaseSummaries`); none for a change request with no
  // phase that committed.
  readonly phaseSummaries: readonly string[];
  // The pull request the change lands through; null on a host without one.
  readonly prUrl: string | null;
}

export interface LandingCommitMessage {
  // The subject line: `[CR-N] <title>`.
  readonly title: string;
  // What follows the subject's blank line; '' when nothing does.
  readonly body: string;
  // The whole message, as `git commit -m` takes it.
  readonly text: string;
}

// `[CR-N] <title>`, on one line: the landing commit's subject and the pull request's title.
export function landingTitle(crNumber: number, crTitle: string): string {
  return `[CR-${String(crNumber)}] ${oneLine(crTitle)}`;
}

// One line per phase that committed a change, in phase order: `Phase N: <name>`. A phase with no
// commit changed nothing on the branch, so it says nothing about what lands.
export function landingPhaseSummaries(
  phases: readonly Pick<PhaseRow, 'phaseNumber' | 'phaseName' | 'commitSha'>[],
): string[] {
  return phases
    .filter((phase) => phase.commitSha !== null)
    .toSorted((a, b) => a.phaseNumber - b.phaseNumber)
    .map((phase) => `Phase ${String(phase.phaseNumber)}: ${oneLine(phase.phaseName)}`);
}

export function landingCommitMessage(input: LandingCommitInput): LandingCommitMessage {
  const title = landingTitle(input.crNumber, input.crTitle);
  const summaries = input.phaseSummaries
    .map((line) => oneLine(line))
    .filter((line) => line !== '')
    .map((line) => `- ${line}`);
  const sections = [
    ...(summaries.length > 0 ? [summaries.join('\n')] : []),
    ...(input.prUrl !== null && input.prUrl !== '' ? [`Pull request: ${input.prUrl}`] : []),
  ];
  const body = sections.join('\n\n');
  return { title, body, text: body === '' ? title : `${title}\n\n${body}` };
}
