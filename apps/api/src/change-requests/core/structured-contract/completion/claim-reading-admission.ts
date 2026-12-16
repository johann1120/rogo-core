// Which claim kinds the reading verifier may settle (verified-review-cycle 3.3) — the ONE list.
//
// The rule. A kind is verified by reading only if the review bench's `claims-verified` check
// (`pnpm review:bench -- --check claims-verified --runs 5`, its `read_all` score: every labelled
// claim of the corpus sent to the reading verifier, whatever the deterministic checks say of it)
// shows, for that kind, BOTH
//   - a reading flip rate STRICTLY UNDER 7.4% — the obligation judge's flip rate on the same corpus
//     today (Phase 0's Baseline: 20 of 271 items over 5 runs, `.review-bench/judge-today/
//     2026-11-04.md`), the threshold the plan sets "from Phase 0's numbers": reading replaces the
//     judge only where it answers more consistently than the judge did; and
//   - ZERO claims labelled true refuted by reading, in any of the runs.
// Each admitted kind carries the bench report's date and figures beside it. A kind is added or
// removed only on a new bench report; the list is never edited by hand otherwise.
//
// A kind not on the list is not a truth claim where the deterministic checks leave a claim of it
// for reading (`CLAIMS_FOR_READING`): the verifier does not read it — the completion check records
// it `undeterminable`, its reason starting `not_admitted` (`claim-verifier-check.ts`) — it stands
// as the doer's assumption, and it cannot be cited as evidence for a `must`: its catalogue entry
// says `admitted: false, settled: false` (`claim-catalogue.ts`) and the conformance rule refuses
// such a citation (`obligation_claim_assumed`). A claim the deterministic checks settle — holds or
// refuted — is citable whatever its kind, admitted or not.

import type { ClaimKind } from '@rogo/api-schemas';

/** The reason a claim left for reading but of a kind not admitted is recorded with. */
export const CLAIM_NOT_ADMITTED = 'not_admitted';

/**
 * The kinds the reading verifier is admitted for (head comment), each with its bench figures.
 *
 * From `.review-bench/claims-verified/2026-11-05.md` (`--runs 5`, `read_all`, 153 labelled claims,
 * verifier `claim-verifier@1` on `headless-codex-gpt-6-1-sol`). Not admitted, with the figure that
 * keeps them out: `exists` (flip 0 of 69, but 9 true claims refuted every run), `command` (flip
 * 0 of 3, but 2 true refuted every run), `fields` (flip 9 of 25, 36.0%; up to 2 true refuted),
 * `order` (flip 2 of 19, 10.5%), `area` (flip 1 of 11, 9.1%), `doc_fact` (flip 3 of 16, 18.8%).
 *
 * The behaviour kinds (11.3) from `.review-bench/claims-verified-code/2026-11-05.md` (`--runs 5`,
 * `read_all`, 51 labelled claims of `test/fixtures/review-bench-code/`, `claim-verifier@4`). Not
 * admitted: `can_throw` (flip 1 of 13, 7.7%; 3–4 true refuted).
 */
export const READING_ADMITTED_KINDS: ReadonlySet<ClaimKind> = new Set<ClaimKind>([
  // 2026-11-05: flip 0 of 9 claims (0.0%) over 5 runs; 0 of 8 true refuted; 1 of 1 false caught
  // every run.
  'setting',
  // 2026-11-05: flip 0 of 1 claim (0.0%) over 5 runs; 0 of 1 true refuted; the corpus holds no
  // false one — admitted on one claim.
  'shell_flag',
  // 2026-11-05 (code corpus): flip 0 of 11 (0.0%); 0 of 8 true refuted; 3 of 3 false caught.
  'reachable',
  // 2026-11-05 (code corpus): flip 1 of 16 (6.3%); 0 of 13 true refuted; 3 of 3 false caught.
  'failure',
  // 2026-11-05 (code corpus): flip 0 of 11 (0.0%); 0 of 8 true refuted; 3 of 3 false caught.
  'retention',
]);

/** Whether a claim of `kind` left for reading is sent to the reading verifier. */
export function readingAdmitted(kind: string): boolean {
  return (READING_ADMITTED_KINDS as ReadonlySet<string>).has(kind);
}
