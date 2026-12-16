// What a start carries from what a change request comes after
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a, "What a start carries"). Work items
// builds it (`core/work-items/carried.ts`); the CR workflow stores it on the row at start and
// renders it into `requirements.md` under "Before you begin: what this comes after"
// (`core/pipeline/carried-section.ts`). One entry per predecessor that completed.

export interface CarriedChangeRequest {
  displayNumber: string;
  repositoryName: string;
  title: string;
  prUrl: string | null;
  mergeSha: string | null;
  // What it changed, per functional area of today's code map.
  changed: { functionalAreaId: string; files: number }[];
  sameRepository: boolean;
  // Its documents on the default branch, when it is in the same repository.
  documentsPath: string | null;
  // Its requirements, clipped to BRIEF_CLIP characters.
  brief: string;
}

export interface CarriedEntry {
  from: {
    kind: 'change_request' | 'work_item';
    id: string;
    displayNumber: string;
    title: string;
  };
  // The order row's note, or the work item order row's.
  note: string | null;
  // The predecessor's change requests: itself, or each of a work item's.
  changeRequests: CarriedChangeRequest[];
}

export type Carried = CarriedEntry[];

export const BRIEF_CLIP = 4000;
