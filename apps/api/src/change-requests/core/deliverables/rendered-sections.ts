// The `##` sections Rogo's renderers write into the design documents a control document's
// instructions cite (model-step-tools 2.4), by the document's path in the change request's docs
// folder. A checklist that tells an author to cite `design/design.md#Requirements` names a section
// no renderer writes — the author then writes a heading of their own to have something to cite —
// so the documents lint refuses a locator into one of these documents whose section is not listed
// here. `contract-conformance.spec.ts` holds the list to what the renderers write: every section a
// canned design renders is listed. A section rendered only for a payload stored before its fields
// existed (`Map proposal`, `Interface changes`, `Data model changes`, `Areas beyond the high-level
// design`) is listed too, since an old design still has it.

export const RENDERED_SECTIONS: ReadonlyMap<string, readonly string[]> = new Map([
  [
    'design/design.md',
    [
      'High-level design',
      'Context',
      'Current behaviour',
      'Goals',
      'Non-goals',
      'Approach',
      'Components',
      'Map proposal',
      'Functional areas',
      'Interface changes',
      'Data model changes',
      'Interfaces',
      'Assumptions',
      'Coverage',
      'Open questions',
    ],
  ],
  ['design/traceability.md', ['Coverage', 'Not addressed', 'Verification', 'Impact neighbors']],
  [
    'design/detailed-design.md',
    [
      'Summary',
      'Current behaviour',
      'Narrative',
      'Files',
      'Other artifacts',
      'Interface changes',
      'Data model changes',
      'Analyses',
      'Verification',
      'Diagrams',
      'Open questions',
      'Areas beyond the high-level design',
      'Functional areas',
    ],
  ],
]);

/** The sections a renderer writes into `path` (CR-docs-relative); null for a document not listed. */
export function renderedSectionsOf(path: string): readonly string[] | null {
  return RENDERED_SECTIONS.get(path) ?? null;
}
