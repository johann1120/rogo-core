// The contract between a doer and its reviewer (plan-review-on-the-shared-doer-reviewer-base 2.2,
// "The contract"): `DoerDelivery<P>` is what a doer promises its reviewer, `ReviewerVerdict<P>`
// what a reviewer gives back — the same base parts for the designer, the planner and the developer
// pairs, generic over each level's payload, each part with one writer.
//
//   DoerDelivery<P>       identity · upstream · payload: P · obligations · documentConformance
//                         (+ carriedAnswers) · claims · checks · delivered · forWorkflow · run ·
//                         revise
//   ReviewerVerdict<P>    identity · reviewed · payload: P · decision + comments ·
//                         documentConformance · claims · attestations · failedList +
//                         gateFailedList · delivered · forWorkflow · run
//
// The parts' schemas and the reader live in `@rogo/api-schemas` (`governance/delivery*.ts`), so the
// web and the run audit read a record through the same declarations the api writes it with; this
// module names them for the api and adds what only the api has: a contract's DECLARATION — its id,
// its side (`reviewProtocol.side`), its payload schema and its extension — which the writer
// (`delivery.ts`) validates a record against.
//
// Extending the base. A pair adds parts; it never redefines one:
// - a typed payload: `DoerDelivery<SubmitDesignInput, …>`;
// - extension parts: declared once per contract in `@rogo/api-schemas`
//   (`SOLUTION_DESIGN_DELIVERY`: `proposedAreas`, `unmappedComponents`, the designer's
//   `renderedDocuments`/`size` under `delivered`), each a top-level key with its schema — a name the
//   base already uses is refused where it is declared (`defineDeliveryExtension`). The writer
//   writes them and the reader reads them; code that needs one depends on its pair's type below,
//   which the compiler makes explicit;
// - abilities: the optional interfaces a pair implements, as before (`RevisableDoer`,
//   `CyclingReviewer`, `ClaimingReviewer` — `review-protocol/adapter.ts`).
//
// The contracts that are no level's doer or reviewer (design and planning triage, the intakes, the
// merge resolution) keep the flat step-output shape (`StepOutputContract`), typed by their
// declarations.
//
// Pure: types and the declarations' check.

import type {
  CODE_REVIEW_VERDICT,
  CR_REVIEW_VERDICT,
  DESIGN_REVIEW_VERDICT,
  DETAILED_DESIGN_DELIVERY,
  DEVELOPER_DELIVERY,
  DeliveryExtension,
  DeliverySide,
  DesignReviewVerdict,
  DoerDelivery,
  PLAN_REVIEW_VERDICT,
  RELEASE_PLAN_DELIVERY,
  ReviewerVerdict,
  SOLUTION_DESIGN_DELIVERY,
  StepOutputDeclaration,
  StoredReleasePlan,
  SubmitCodeReviewInput,
  SubmitDesignInput,
  SubmitDetailedDesignInput,
  SubmitFileChangesInput,
  SubmitPlanReviewInput,
  SubmitReviewInput,
} from '@rogo/api-schemas';
import { baseExtension, deliveryExtensionOf, stepOutputDeclarationOf } from '@rogo/api-schemas';
import type { ZodRawShape, ZodType } from 'zod';

export type {
  CarriedAnswers,
  DeliveredConformanceRow,
  DeliveryExtension,
  DeliveryExtensionPart,
  DeliveryIdentity,
  DeliveryPayloadReads,
  DeliveryProblem,
  DeliveryRead,
  DeliverySide,
  DoerDelivery,
  DoerDeliveryRecord,
  FailedEntryRecord,
  ForWorkflow,
  OutOfBoundsPart,
  PersonVerdict,
  RecordedCheckRecord,
  ReviewedPart,
  ReviewerVerdict,
  ReviewerVerdictRecord,
  RunPart,
  StepOutput,
  UpstreamRef,
} from '@rogo/api-schemas';

/**
 * A level contract's delivery declaration: what its writer validates a record against and its
 * reader reads it by. `side` is the contract's `reviewProtocol.side`; `extension` is the one its
 * contract id registered (declared once, in `@rogo/api-schemas`).
 */
export interface DeliveryContract<
  P = Record<string, unknown>,
  S extends DeliverySide = DeliverySide,
  E extends DeliveryExtension = DeliveryExtension,
> {
  readonly contractId: string;
  readonly side: S;
  // The payload as stored (`storedSchema ?? schema`): what `payload` must parse with.
  readonly payloadSchema: ZodType<P>;
  readonly extension: E;
  // The level it is the doer or a reviewer of (`LevelDefinition.id`), which the writer stamps in
  // the record's identity; absent: no declared level's (the final review).
  readonly levelId?: string;
}

/**
 * A contract's delivery declaration, checked once: its extension is the one its id registered (a
 * contract with none registered gets the base alone), and on its side.
 */
export function deliveryContract<P, S extends DeliverySide, E extends DeliveryExtension>(declared: {
  contractId: string;
  side: S;
  payloadSchema: ZodType<P>;
  extension?: E;
  levelId?: string;
}): DeliveryContract<P, S, E> {
  const registered = deliveryExtensionOf(declared.contractId);
  const extension = (declared.extension ?? registered ?? baseExtension(declared.side)) as E;
  if (registered !== undefined && extension !== registered) {
    throw new Error(
      `delivery contract ${declared.contractId}: its extension is declared once, in @rogo/api-schemas`,
    );
  }
  if (extension.side !== declared.side) {
    throw new Error(
      `delivery contract ${declared.contractId}: a ${extension.side} extension on a ${declared.side}`,
    );
  }
  return {
    contractId: declared.contractId,
    side: declared.side,
    payloadSchema: declared.payloadSchema,
    extension,
    ...(declared.levelId !== undefined && { levelId: declared.levelId }),
  };
}

// ── each pair's types ────────────────────────────────────────────────────────

/** The architect's delivery: the judged design, and the areas it proposes. */
export type ArchitectDelivery = DoerDelivery<SubmitDesignInput, typeof SOLUTION_DESIGN_DELIVERY>;
/** The detailed design's delivery: its files and areas. */
export type DetailedDesignDelivery = DoerDelivery<
  SubmitDetailedDesignInput,
  typeof DETAILED_DESIGN_DELIVERY
>;
/** The planner's delivery: its phase specs and what no phase covers. */
export type PlannerDelivery = DoerDelivery<StoredReleasePlan, typeof RELEASE_PLAN_DELIVERY>;
/** The developer's delivery: the areas it touched, its deferred specs, a final fix's commit. */
export type DeveloperDelivery = DoerDelivery<SubmitFileChangesInput, typeof DEVELOPER_DELIVERY>;

/** A design review's verdict (the architect's and the detailed design's): escapes, challenges. */
export type DesignReviewerVerdict = ReviewerVerdict<
  DesignReviewVerdict,
  typeof DESIGN_REVIEW_VERDICT
>;
/** A plan review's verdict. */
export type PlanReviewerVerdict = ReviewerVerdict<
  SubmitPlanReviewInput,
  typeof PLAN_REVIEW_VERDICT
>;
/** A code review's verdict: its evidence and the findings it dropped. */
export type CodeReviewerVerdict = ReviewerVerdict<
  SubmitCodeReviewInput,
  typeof CODE_REVIEW_VERDICT
>;
/** The final review's verdict. */
export type FinalReviewerVerdict = ReviewerVerdict<SubmitReviewInput, typeof CR_REVIEW_VERDICT>;

// ── the step-output shape ────────────────────────────────────────────────────

/** A non-level contract's step-output declaration: its payload schema and its hoisted fields. */
export interface StepOutputContract<
  P = Record<string, unknown>,
  F extends ZodRawShape = ZodRawShape,
> {
  readonly contractId: string;
  readonly payloadSchema: ZodType<P>;
  readonly declaration: StepOutputDeclaration<F>;
}

/** A non-level contract's step-output declaration, the one its id registered. */
export function stepOutputContract<P>(declared: {
  contractId: string;
  payloadSchema: ZodType<P>;
}): StepOutputContract<P> {
  const declaration = stepOutputDeclarationOf(declared.contractId);
  if (declaration === undefined) {
    throw new Error(`step output ${declared.contractId}: no step-output declaration registered`);
  }
  return { contractId: declared.contractId, payloadSchema: declared.payloadSchema, declaration };
}

/**
 * A recorded check as the writer takes it (`recorded-checks.ts` `RecordedCheck` is one): the
 * check's full result (plan-review-on-the-shared-doer-reviewer-base 4.1) — every item it looked at,
 * clear ones included, and its typed findings.
 */
export interface RecordedCheckInput {
  readonly waiver?: import('@rogo/api-schemas').CrCheckWaiver;
  readonly checkId: string;
  readonly describe: string;
  readonly mode: 'blocking' | 'advisory';
  readonly codes: readonly string[];
  readonly items: readonly {
    readonly kind: 'obligation' | 'part';
    readonly id: string;
    readonly outcome: 'clear' | 'flagged' | 'not_checked' | 'waived';
    readonly codes?: readonly string[];
  }[];
  readonly findings: readonly unknown[];
}
