// What a change request's code commits say (_plans/cr-lands-as-one-commit.md 1.4). The CR branch
// carries code commits only — one per phase, and the final review's fix — so each says what it
// changed, never which step made it: a step key means nothing a week later. Pure: no port.

import { oneLine } from '@rogo/api-schemas/primitives';

export interface PhaseCommitInput {
  readonly crNumber: number;
  readonly phaseNumber: number;
  readonly phaseName: string;
  // The phase as the plan describes it; written under the subject when it says more than the name.
  readonly description: string | null;
}

// `[CR-N] Phase N: <name>`, then the plan's description of the phase.
export function phaseCommitMessage(input: PhaseCommitInput): string {
  const name = oneLine(input.phaseName);
  const subject = `[CR-${String(input.crNumber)}] Phase ${String(input.phaseNumber)}: ${name}`;
  const description = input.description?.trim() ?? '';
  return description === '' || oneLine(description) === name
    ? subject
    : `${subject}\n\n${description}`;
}

// `[CR-N] Final review fix`: the fixes the change request's final review asked for.
export function finalFixCommitMessage(crNumber: number): string {
  return `[CR-${String(crNumber)}] Final review fix`;
}

// `[CR-N] Design decisions and known facts`: what the target repository keeps of the change
// request's records (`_rogo/` outside the CR folder), committed before it lands.
export function keptRecordsCommitMessage(crNumber: number): string {
  return `[CR-${String(crNumber)}] Design decisions and known facts`;
}
