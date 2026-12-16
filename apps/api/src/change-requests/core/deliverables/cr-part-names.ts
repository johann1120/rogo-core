// The parts of a change request's record `cr_record` reads (model-step-tools 5.1), by name — a leaf,
// so the run facts and the tool layer name them without importing the readers. The one list is the
// wire's (`CR_RECORD_PARTS`): the operator's tool and a run's take the same parts.

import { CR_RECORD_PARTS } from '@rogo/api-schemas';

export const CR_PARTS = CR_RECORD_PARTS;
export type CrPart = (typeof CR_PARTS)[number];
