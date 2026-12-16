// The line a kind that takes one change request says about needs_epic, once the owner decided the
// shape (_plans/intake-reruns-and-ask-about-intake.md 3.3): the verdict was a suggestion, and their
// decision binds. With no owner shape each kind keeps its own line, word for word.

import { type OwnerShape, SHAPE_DECISION_ID } from '../shape.js';

export function ownerShapeLine(shape: OwnerShape): string {
  return shape === 'one'
    ? `- The shape is the owner's: they decided one change request (${SHAPE_DECISION_ID}). A needs_epic verdict is only a suggestion and they overruled it — answer proceed with one change request.`
    : `- The shape is the owner's: they decided it goes on as an Epic (${SHAPE_DECISION_ID}). Answer needs_epic and propose the change requests it would need.`;
}
