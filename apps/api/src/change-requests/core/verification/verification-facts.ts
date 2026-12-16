// What Rogo runs to verify a change request's work, and where (model-step-tools 5.8): the commands
// its submit's completion check runs, what local verification runs on a managed lease beside them
// (the repository's required scripts), and what runs outside the developer altogether
// (`outsideDeveloperNames`) — so a step names checks as they will run, never as it guesses them.
// Every value is the verification policy's own (`resolveVerificationPolicy`) and the runner's
// (`fingerprintInputs`, which runs nothing); nothing here decides what they do not.

import {
  outsideDeveloperNames,
  type RequiredVerificationFact,
} from '../domain/required-verification-facts.js';
import { resolveVerificationPolicy } from '../domain/verification-policy.js';
import type { VerifyOptions } from '../ports/VerificationRunner.port.js';

export interface VerificationFactsSources {
  readonly settings: () => Promise<Record<string, unknown>>;
  // The runner's quick commands for these options, as `<file> <args…>`; null when it would skip
  // the run (no package.json) or cannot tell.
  readonly quickCommands: (
    options: VerifyOptions,
  ) => Promise<{ packageManager: string; commands: readonly string[] } | null>;
  readonly requiredFacts: (
    settings: Record<string, unknown>,
  ) => Promise<readonly RequiredVerificationFact[]>;
}

export interface VerificationFacts {
  readonly says: string;
  // The completion check at the submit: what runs in the developer's own sandbox.
  readonly atSubmit: {
    readonly packageManager: string | null;
    readonly commands: readonly string[];
    readonly skipped: string | null;
  };
  // Local verification, on a managed lease, after the developer: the required scripts.
  readonly inLocalVerification: {
    readonly requiredScripts: readonly { name: string; command: string; aliases: string[] }[];
  };
  // Never the developer's to run, by any of these names: a `doneMeans` that names one is refused.
  readonly outsideDeveloper: readonly string[];
  // The repository's verification settings do not resolve: what the run would fail on.
  readonly error?: string;
}

/** What runs at the submit, in local verification, and outside the developer. */
export async function verificationFactsOf(
  sources: VerificationFactsSources,
): Promise<VerificationFacts> {
  const settings = await sources.settings();
  const policy = resolveVerificationPolicy(settings, 'completion');
  const quick = policy.error === undefined ? await sources.quickCommands(policy.options) : null;
  const required = await sources.requiredFacts(settings);
  const requiredScripts = required.map((fact) => ({
    name: fact.name,
    command: fact.command,
    aliases: fact.aliases,
  }));
  const outside = outsideDeveloperNames(required);
  return {
    says:
      'At the submit Rogo runs `atSubmit.commands` in your sandbox; local verification runs ' +
      '`inLocalVerification.requiredScripts` on a managed lease after you; nothing in ' +
      '`outsideDeveloper` is yours to run or name as done.',
    atSubmit: {
      packageManager: quick?.packageManager ?? null,
      commands: quick?.commands ?? [],
      skipped:
        quick === null ? 'no repository check would run (no package.json, or unknown)' : null,
    },
    inLocalVerification: { requiredScripts },
    outsideDeveloper: outside,
    ...(policy.error !== undefined && { error: policy.error }),
  };
}
