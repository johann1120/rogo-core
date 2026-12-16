-- Rework an Epic's plan (_plans/initiatives-and-epics/detailed-design-stage4.md, 9b).
--
-- An intake has a purpose: `shape` (every intake until now: it shapes the work item into change
-- requests) or `rework` (it writes an Epic's next plan version: it keeps, restates or drops each
-- draft and names what changes for each started change request), and a rework carries its reason.
-- Every existing row is `shape`.

-- AlterTable
ALTER TABLE "cr_intake"."intakes" ADD COLUMN "purpose" VARCHAR(20) NOT NULL DEFAULT 'shape',
ADD COLUMN "reason" TEXT;

-- ── By hand: what Prisma does not model ────────────────────────────────────

ALTER TABLE "cr_intake"."intakes" ADD CONSTRAINT "intakes_purpose_known"
  CHECK (purpose IN ('shape', 'rework'));
-- A rework says why.
ALTER TABLE "cr_intake"."intakes" ADD CONSTRAINT "intakes_rework_has_reason"
  CHECK (purpose <> 'rework' OR (reason IS NOT NULL AND length(trim(reason)) > 0));
