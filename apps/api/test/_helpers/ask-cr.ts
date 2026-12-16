// "Ask about this CR" on the Ask framework, as the specs that pinned the CR assistant build it
// (_plans/intake-reruns-and-ask-about-intake.md, Phase 4's Verification): one `AskService` whose
// registry holds the `cr` start, wired from the CR assistant's old deps — so each ported spec keeps
// its fakes and its assertions, and opens with `crStart(id)`.

import {
  AskService,
  type AskServiceDeps,
} from '../../src/agent-execution/core/assist/AskService.js';
import { type AskStart, AskStarts } from '../../src/agent-execution/core/assist/starts.js';
import {
  type CrAskStartDeps,
  crAskStart,
} from '../../src/change-requests/core/assist-starts/cr.js';

export type CrAskServiceDeps = Omit<AskServiceDeps, 'starts' | 'folderOf'> &
  CrAskStartDeps & {
    folderOf: (conversationId: string, sessionKey: string) => Promise<string>;
  };

export function crAskStarts(deps: CrAskStartDeps): AskStarts {
  return new AskStarts([
    crAskStart({
      customerOf: deps.customerOf,
      subjectOf: deps.subjectOf,
      crOf: deps.crOf,
      customerOfRepository: deps.customerOfRepository,
    }),
  ]);
}

export function crAskService(deps: CrAskServiceDeps): AskService {
  const { customerOf, subjectOf, crOf, customerOfRepository, ...rest } = deps;
  return new AskService({
    ...rest,
    starts: crAskStarts({ customerOf, subjectOf, crOf, customerOfRepository }),
  });
}

// The start "Ask about this CR" opens.
export function crStart(changeRequestId: string): AskStart {
  return { kind: 'cr', subjectId: changeRequestId };
}
