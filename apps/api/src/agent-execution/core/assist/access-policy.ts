// One policy per Ask access value. The Ask boundary resolves the setting; session composition,
// mounting and the tool guard read that resolved value rather than deciding access independently.

import { READ_ONLY_DISALLOWED_TOOLS } from '../../../change-requests/core/structured-contract/read-only-tools.js';
import type { AskAccess } from '../../../shared/core/domain/ask-access.js';
import type { AgentSessionParams } from '../ports/AgentSessionRunner.port.js';
import type { ToolRef } from '../ports/ConversationPurposes.port.js';
import { SITE_ASK_TOOLS } from './site-tools.js';

export interface AskPolicySubject {
  readonly promptLines: string;
  readonly intro: string;
  readonly codeLine: string;
}

export interface AskAccessPolicy {
  readonly access: AskAccess;
  readonly everyTool: boolean;
  readonly cards: boolean;
  readonly confineReads: boolean;
  readonly cardEveryAct: boolean;
  readonly ownerOnly: boolean;
  readonly announcesNoCode: boolean;
  readonly tools?: readonly ToolRef[];
  readonly actLine: string;
  readonly voiceLines?: readonly string[];
  subject?(name: string): AskPolicySubject;
  sessionParams(readsDirectories: boolean, roots: readonly string[]): Partial<AgentSessionParams>;
}

const POLICIES: Readonly<Record<AskAccess, AskAccessPolicy>> = {
  full: {
    access: 'full',
    everyTool: true,
    cards: false,
    confineReads: false,
    cardEveryAct: false,
    ownerOnly: false,
    announcesNoCode: true,
    actLine:
      'When the person wants something done, call the act tool. This Ask has full access: acts run immediately and are audited. Actions reserved to a person, including accepting a check, still need their approval card. Never claim an act happened until its tool says it was done.',
    sessionParams: (_readsDirectories, roots) => ({
      askAccess: 'full',
      permissionMode: 'bypassPermissions',
      confineReads: false,
      additionalDirectories: [...roots],
    }),
  },
  confined: {
    access: 'confined',
    everyTool: false,
    cards: true,
    confineReads: true,
    cardEveryAct: false,
    ownerOnly: false,
    announcesNoCode: true,
    actLine:
      'When the person wants something done, call the act tool: every act shows them a card with the call in words and your reason, and nothing happens until they approve it there. Never claim an act happened until its tool says it was approved and done.',
    sessionParams: (readsDirectories) => ({
      permissionMode: 'default',
      tools: readsDirectories ? ['Read', 'Grep'] : [],
      allowedTools: readsDirectories ? ['Read', 'Grep'] : [],
      ...(readsDirectories && { confineReads: true }),
      disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
    }),
  },
  site: {
    access: 'site',
    everyTool: false,
    cards: true,
    confineReads: true,
    cardEveryAct: true,
    ownerOnly: true,
    announcesNoCode: false,
    tools: SITE_ASK_TOOLS,
    actLine:
      'When the person wants something changed, call the tool for it: every change shows them a card in product words, and nothing happens until they accept it there. Never claim a change happened until its tool says it was accepted and done.',
    voiceLines: [
      'You are talking with a product person, not an engineer. Answer in plain product language: what the product does and what would change for its users.',
      'Prefer no code in your answers: no code blocks, file names or paths. Describe behaviour.',
      'Delivery internals are not yours to share here: logs, reviews, checks, costs, models, branches and commits.',
    ],
    subject: (name) => ({
      promptLines: [
        `You help a product person with "${name}" in their product.`,
        'Read what you need through the site tools you are given (site_place, site_areas, site_requests, site_request, site_request_progress) before you answer.',
      ].join('\n'),
      intro: `The person opened you on "${name}". Wait: they ask.`,
      codeLine:
        'The read-only folders below are the product’s code. Read them to understand how the product behaves, and describe that behaviour in product words.',
    }),
    sessionParams: (readsDirectories) => ({
      permissionMode: 'default',
      tools: readsDirectories ? ['Read', 'Grep'] : [],
      allowedTools: readsDirectories ? ['Read', 'Grep'] : [],
      ...(readsDirectories && { confineReads: true }),
      disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
    }),
  },
};

const POLICY_BY_ACCESS: ReadonlyMap<string, AskAccessPolicy> = new Map(Object.entries(POLICIES));

export function askAccessPolicy(access: AskAccess = 'confined'): AskAccessPolicy {
  return POLICY_BY_ACCESS.get(access) ?? POLICIES.confined;
}
