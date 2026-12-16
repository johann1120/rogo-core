// The claim verdict record (verified-review-cycle 3.1): per claim a doer's delivery states, what the
// one verifier found — `holds`, `refuted` or `undeterminable` — with the evidence it rests on, how
// it was found (`deterministic`: the pure checks of `claim-checks.ts`; `reading`: the reading
// verifier, an agent with repo read tools), who found it (the verifier's agent, model and prompt
// version; null for a deterministic check) and the digest of every input the verification read.
//
// Truth is decided once and everyone reads this record (principle 1): it rides on the delivered
// output beside the validation summary (`claimVerdicts`), and the reviewers and the obligation
// ledger read it as data. A verdict stands while its inputs are unchanged (`needsVerifying`,
// `shared/core/domain/citation/claim-verdicts.ts`): the claim, and the content of EVERY file the
// verification read — the subject, the files the verifier traced, the configuration it read and
// any counter-evidence — not only the files the claim cites, because a callee can change while
// the citations stay the same. A reply or an argument is no input: it changes nothing.
//
// Read loosely by a later release (`claimVerdictsSchema.safeParse` per entry): a stored output is
// read back after the shape grew.

import { z } from 'zod';

import { CLAIM_ID_PATTERN, CLAIMS_MAX } from './review-protocol.js';

export const CLAIM_VERDICTS = ['holds', 'refuted', 'undeterminable'] as const;
export const claimVerdictValueSchema = z.enum(CLAIM_VERDICTS);
export type ClaimVerdictValue = z.infer<typeof claimVerdictValueSchema>;

export const CLAIM_VERDICT_METHODS = ['deterministic', 'reading'] as const;
export const claimVerdictMethodSchema = z.enum(CLAIM_VERDICT_METHODS);
export type ClaimVerdictMethod = z.infer<typeof claimVerdictMethodSchema>;

// Where the output keeps the record (beside `validation`).
export const CLAIM_VERDICTS_OUTPUT_KEY = 'claimVerdicts';

// One step of the evidence: a place in the repo (`path`, its line or lines) and what is there —
// the line as written (`text`), and what it says in the claim's terms (`found`).
export const claimEvidenceSpanSchema = z.object({
  path: z.string().min(1).max(300),
  line: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
  text: z.string().max(500).optional(),
  found: z.string().max(500).optional(),
});
export type ClaimEvidenceSpan = z.infer<typeof claimEvidenceSpanSchema>;

// Who read: the verifier's agent (its execution profile), the model it ran on (`<harness>/<model>`)
// and the version of the prompt it was asked with — pinned, so a verdict says what produced it.
export const claimVerifierIdentitySchema = z.object({
  agent: z.string().min(1).max(200),
  model: z.string().min(1).max(200),
  promptVersion: z.string().min(1).max(100),
});
export type ClaimVerifierIdentity = z.infer<typeof claimVerifierIdentitySchema>;

// One file the verification read, by repo path, with the digest of its content when it read it;
// null: nothing was there, or it could not be read — which is an input too.
export const claimInputReadSchema = z.object({
  path: z.string().min(1).max(300),
  digest: z.string().max(64).nullable(),
});
export type ClaimInputRead = z.infer<typeof claimInputReadSchema>;

// A reviewer's challenge as a verification's input (3.5): who gave it and the places it named.
export const claimChallengeInputSchema = z.object({
  by: z.string().min(1).max(64),
  locators: z.array(z.string().min(1).max(300)).min(1).max(10),
});
export type ClaimChallengeInput = z.infer<typeof claimChallengeInputSchema>;

// Where a reviewer's output keeps the verdicts its challenges got (beside `upstreamConformance`).
export const CLAIM_CHALLENGES_OUTPUT_KEY = 'claimChallenges';

export const claimVerdictSchema = z.object({
  claimId: z.string().regex(CLAIM_ID_PATTERN),
  verdict: claimVerdictValueSchema,
  // The places it rests on, file:line each, in the order the verification traced them.
  evidence: z.array(claimEvidenceSpanSchema).max(30).default([]),
  method: claimVerdictMethodSchema,
  verifier: claimVerifierIdentitySchema.nullable(),
  // The hash of the claim and of every input below (`claimInputsDigest`).
  inputsDigest: z.string().min(1).max(64),
  // The hash of the claim alone (`claimDigest`): what tells "this claim" from a changed one.
  claimDigest: z.string().min(1).max(64),
  // Every file the verification read, with its digest then.
  reads: z.array(claimInputReadSchema).max(200).default([]),
  // The counter-evidence locators the verification read (3.4); absent: none was given.
  counterEvidence: z.array(z.string().min(1).max(300)).max(10).optional(),
  // One line: why it is undeterminable (the check's `why`, `not_verified`), or the verifier's
  // answer in its own words when it refuted.
  reason: z.string().max(500).optional(),
  // The person was asked about this standing refutation (3.4): the ask's id.
  disputeAskId: z.string().min(1).max(100).optional(),
  // A reviewer's challenge it was decided on (3.5): who challenged (the reviewer's activity type)
  // and the places it gave. A new input like counter-evidence — its locators join the digest — and
  // one that stays an input of the verdict: the doer cannot withdraw it. Absent: none.
  challenge: claimChallengeInputSchema.optional(),
});
export type ClaimVerdict = z.infer<typeof claimVerdictSchema>;

export const claimVerdictsSchema = z.array(claimVerdictSchema).max(CLAIMS_MAX);
export type ClaimVerdicts = z.infer<typeof claimVerdictsSchema>;

// One challenge a reviewer's delivery carries (3.5), under `claimChallenges`: the claim it named
// (its producer and id), the places it gave, and the verdict the verifier gave on them — null when
// none was given (the run had no verifier to ask). Read loosely, entry by entry, by a later release.
export const deliveredClaimChallengeSchema = z.object({
  activityType: z.string().min(1).max(64),
  claimId: z.string().regex(CLAIM_ID_PATTERN),
  locators: z.array(z.string().min(1).max(300)).min(1).max(10),
  toHold: z.string().max(400).optional(),
  verdict: claimVerdictSchema.nullable(),
});
export type DeliveredClaimChallenge = z.infer<typeof deliveredClaimChallengeSchema>;
