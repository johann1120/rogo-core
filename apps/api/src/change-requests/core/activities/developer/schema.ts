// Single-source re-export of this activity's wire schema
// (`packages/api-schemas/src/change-requests/implementation/file-changes.ts`). The activity
// folder never re-declares a shape.

export type {
  DeveloperDeviation,
  FileOperation,
  SubmitFileChangesInput,
  SubmittedFileChange,
} from '@rogo/api-schemas';
export {
  advertisedFileChangesSchema,
  fileChangeSchema,
  fileOperationSchema,
  renderFileChangesSummary,
  storedFileChangesSchema,
  submitFileChangesGateSchema,
  submitFileChangesSchema,
} from '@rogo/api-schemas';
