// The CR folder as an export of the store (_plans/one-cr-store.md, 9.1). Every file of
// `_rogo/change-requests/CR-<n>-<slug>/` — `requirements.md`, `documents-profile.json`, `plan.yaml`,
// `phase-plan.md`, the stage documents, each step's `result.*`, `output.md`, `instructions.md`,
// `rejected.md`, `override.md`, `failed.md` / `abandoned.md` / `timed-out.md` — is a revision in the
// store first (`IProducedDocumentRepository`), and the worktree holds its export: the bytes of the
// revision, written from the outbox's entry (`ICrOutbox`). Readers read the store; only the
// developer agent and a person in their editor read the folder, as the export it is.
//
// Nothing of it is ever committed (_plans/cr-lands-as-one-commit.md 1.3): the folder is git-ignored
// in every worktree, and the store is the receipt. Three ways out:
//   - a delivery (`deliverStepFiles`): the entries of its own attempt only, each path at its newest
//     revision, so a parallel renderer's draft never lands in another delivery's files; marked
//     exported once written (`acknowledge`);
//   - a write the worktree needs at once (`written`): a plan update, a rendered document, a reset,
//     the person's brief. An entry no attempt owns is marked once its bytes are in the worktree; an
//     attempt's entry waits for its delivery;
//   - the whole folder (`materialize`), where git no longer restores it: a worktree made or made
//     again, a redo's reset, a person's own worktree.

export interface CrDeliveryExportInput {
  readonly changeRequestId: string;
  // The attempt delivering; null for a delivery no attempt owns (an override, a person's verdict
  // recorded by no attempt).
  readonly activityRecordId: string | null;
  readonly worktreePath: string;
  // The step folder (repository relative, `…/steps/<step key>`): every entry of the attempt under it
  // is the delivery's. Ignored when the delivery has no attempt.
  readonly stepDir: string;
  // The delivery's own files and the documents rendered beside it (repository relative).
  readonly paths: readonly string[];
}

export interface CrDeliveryExport {
  // The repository paths written.
  readonly paths: readonly string[];
  // The outbox entries written, to mark exported.
  readonly entries: readonly string[];
}

export interface CrWrittenInput {
  readonly changeRequestId: string;
  readonly worktreePath: string;
  // The revision (`produced_document_revisions.id`) to write out.
  readonly revisionId: string;
}

export interface CrMaterializeInput {
  readonly changeRequestId: string;
  readonly worktreePath: string;
  // The CR folder, repository relative (`_rogo/change-requests/CR-<n>-<slug>`).
  readonly crDocsDir: string;
  // The folder as the store held it before this moment (a redo's reset point); absent: now.
  readonly asOf?: Date;
  // False: written over what is there, nothing removed first — a person's own worktree, which may
  // hold a result they have not delivered yet. Absent: cleared first.
  readonly clear?: boolean;
}

export type CrFilesInput = Pick<
  CrMaterializeInput,
  'changeRequestId' | 'worktreePath' | 'crDocsDir'
>;

export interface ICrFolderExport {
  delivery(input: CrDeliveryExportInput): Promise<CrDeliveryExport>;
  // The worktree's CR folder cleared and written again: each path's newest revision (before
  // `asOf`). Returns the paths written.
  materialize(input: CrMaterializeInput): Promise<readonly string[]>;
  writeFiles(input: CrFilesInput): Promise<void>;
  acknowledge(changeRequestId: string, entries: readonly string[]): Promise<void>;
  written(input: CrWrittenInput): Promise<void>;
}

let implementation: ICrFolderExport | undefined;

export function registerCrFolderExport(value: ICrFolderExport): void {
  implementation = value;
}

export function getCrFolderExport(): ICrFolderExport {
  if (implementation === undefined) throw new Error('ICrFolderExport not wired');
  return implementation;
}

export function resetCrFolderExport(): void {
  implementation = undefined;
}
