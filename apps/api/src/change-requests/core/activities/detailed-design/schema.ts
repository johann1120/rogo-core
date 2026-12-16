// Single-source re-export of this activity's wire schemas
// (`packages/api-schemas/src/change-requests/design/detailed-design.ts`). The activity folder
// never re-declares a shape.

export type {
  DetailedChangeEntry,
  DetailedDesignArtifact,
  DetailedDesignFile,
  ReviseDetailedDesignInput,
  SubmitDetailedDesignInput,
} from '@rogo/api-schemas';
export {
  askedDetailedDesignSchema,
  DETAILED_DESIGN_FILE_STATUSES,
  detailedDesignArtifactSchema,
  detailedDesignFileSchema,
  reviseDetailedDesignSchema,
  storedDetailedDesignSchema,
  submitDetailedDesignSchema,
  UNMAPPED_AREA,
} from '@rogo/api-schemas';
