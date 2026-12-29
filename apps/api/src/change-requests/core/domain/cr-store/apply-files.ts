import type { FilesChange } from './changes-files.js';
import type { CrDocument } from './document.js';

function filesRecorded(doc: CrDocument, change: FilesChange): CrDocument {
  return { view: { ...doc.view, files: change.files }, generation: doc.generation };
}

export const FILES_RULES = { filesRecorded };
