import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { setIntakeQuestionLevel } from './cr-intake.routes.js';
import { toHttpError } from './http.js';

export const INTAKE_EDITOR_TOOLS = {
  intake_question_level: {
    effect: 'act',
    description:
      'Change how much an intake’s question matters (`level`), as the intake page does: `questionId` from explain_intake.',
    run: async (by, { intakeId, questionId, ...body }) => {
      try {
        return await setIntakeQuestionLevel(intakeId, questionId, body, actorId(by));
      } catch (error) {
        throw toHttpError(error);
      }
    },
  },
} as const satisfies Partial<EditorTools>;
