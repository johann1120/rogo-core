// A change request's `requirements.md` as intake hands it down
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e,
// "`renderBrief`"): the work item in its own words, its proposed approach, the "Done when"
// lines this change request covers, and the other change requests of the same intake, so
// design reads its part beside the whole. For an Epic's change request, its
// place in the Epic too: the components it implements, the contracts it
// honours, its wave and what it comes after, and the Epic's goals and
// non-goals (`high-level-design.md`: what an Epic hands each CR).

import {
  type EpicPlan,
  GUIDANCE_LABEL,
  GUIDANCE_RULE,
  type Proposal,
  type ProposedChangeRequest,
  plainAttachmentRefs,
} from '@rogo/api-schemas';

import { withoutTriageCode } from '../../../shared/core/domain/triage-sections.js';
import type { WorkItemForIntake } from '../../../work-tracking/core/ports/WorkItemReader.port.js';

type Names = ReadonlyMap<string, string>;

function repositoryOf(id: string, names: Names): string {
  return names.get(id) ?? id;
}

function coversLine(cr: ProposedChangeRequest): string {
  return cr.covers.length === 0
    ? 'This change request covers none of the "Done when" lines.'
    : `This change request covers: ${cr.covers.join(', ')}.`;
}

function workItemPart(workItem: WorkItemForIntake): string[] {
  const lines = [`## ${workItem.displayNumber} in its own words`, ''];
  for (const section of workItem.sections) {
    lines.push(
      `### ${section.label}`,
      '',
      plainAttachmentRefs(withoutTriageCode(section.text)),
      '',
    );
  }
  // Its files by name (_plans/target-chat-and-attachments.md, 2.5): the CR's workspace does not
  // hold them, so design reads that they exist and what they are called.
  if (workItem.attachments.length > 0) {
    lines.push('### Attached', '', ...workItem.attachments.map((file) => `- ${file.filename}`), '');
  }
  if (workItem.doneWhen.length > 0) {
    lines.push('### Done when', '', ...workItem.doneWhen.map((l) => `- **${l.id}** ${l.text}`), '');
  }
  // Its proposed approach (_plans/plans-in-rogo-work-units.md, 1.3): apart from what is needed, so
  // design follows it as a default and says where it departs. None, no section.
  if (workItem.guidance !== null) {
    lines.push(
      `### ${GUIDANCE_LABEL}`,
      '',
      plainAttachmentRefs(workItem.guidance).trimEnd(),
      '',
      GUIDANCE_RULE,
      '',
    );
  }
  if (workItem.settled.length > 0) {
    lines.push(
      '### Settled on its form',
      '',
      ...workItem.settled.map((fact) => `- ${fact.name}: ${fact.value}`),
      '',
    );
  }
  return lines;
}

function siblingsPart(proposal: Proposal, cr: ProposedChangeRequest, names: Names): string[] {
  const others = proposal.changeRequests.filter((other) => other.key !== cr.key);
  if (others.length === 0) return [];
  return [
    '## The other change requests of this intake',
    '',
    ...others.map(
      (other) =>
        `- **${other.key}** ${other.title}, in ${repositoryOf(other.repositoryId, names)}: covers ${
          other.covers.length === 0 ? 'no "Done when" line' : other.covers.join(', ')
        }`,
    ),
    '',
  ];
}

function bullets(items: readonly string[], none: string): string[] {
  return items.length === 0 ? [none] : items.map((item) => `- ${item}`);
}

function epicPart(
  workItem: WorkItemForIntake,
  plan: EpicPlan,
  proposal: Proposal,
  cr: ProposedChangeRequest,
  names: Names,
): string[] {
  const components = new Map(plan.components.map((component) => [component.key, component]));
  const titles = new Map(proposal.changeRequests.map((other) => [other.key, other.title]));

  const implemented = plan.components
    .filter((component) => component.implementedBy.includes(cr.key))
    .map((component) => {
      const area =
        component.functionalAreaId === undefined ? '' : `, area ${component.functionalAreaId}`;
      return `**${component.key} ${component.name}** (${component.change}${area}): ${component.role}`;
    });

  const contracts = plan.contracts
    .filter((contract) => contract.honouredBy.includes(cr.key))
    .map((contract) => {
      const sides = contract.between
        .map((key) => components.get(key))
        .filter((component) => component !== undefined);
      const other =
        sides.find((component) => !component.implementedBy.includes(cr.key)) ?? sides[0];
      const withWhom =
        other === undefined
          ? ''
          : ` with ${repositoryOf(other.repositoryId, names)} (${other.name})`;
      return `**${contract.key}**${withWhom}: ${contract.what}`;
    });

  const placed = [...plan.waves.entries()].find(([, wave]) => wave.changeRequests.includes(cr.key));
  const when =
    placed === undefined
      ? 'It is in no wave of the plan.'
      : `Wave ${String(placed[0] + 1)} of ${String(plan.waves.length)}: ${placed[1].why}`;
  const before = cr.after.map((key) => `${key} (${titles.get(key) ?? key})`);
  const after =
    before.length === 0 ? 'Nothing comes before it.' : `It comes after ${before.join(', ')}.`;

  return [
    `## Its part in ${workItem.displayNumber}`,
    '',
    '### Components it implements',
    '',
    ...bullets(implemented, 'None named.'),
    '',
    '### Contracts it honours',
    '',
    ...bullets(contracts, 'None: it crosses no repository line.'),
    '',
    '### When it runs',
    '',
    when,
    '',
    after,
    '',
    `### The goals of ${workItem.displayNumber}`,
    '',
    ...bullets(plan.goals, 'None stated.'),
    '',
    '### Its non-goals',
    '',
    ...bullets(plan.nonGoals, 'None stated.'),
    '',
  ];
}

export function renderBrief(input: {
  workItem: WorkItemForIntake;
  proposal: Proposal;
  key: string;
  repositoryNames: ReadonlyMap<string, string>;
}): string {
  const { workItem, proposal, key, repositoryNames } = input;
  const cr = proposal.changeRequests.find((candidate) => candidate.key === key);
  if (cr === undefined) throw new Error(`The proposal has no change request ${key}.`);
  const lines = [
    `# ${cr.title}`,
    '',
    `From ${workItem.displayNumber}: ${workItem.title}`,
    '',
    ...workItemPart(workItem),
    '## This change request',
    '',
    `Repository: ${repositoryOf(cr.repositoryId, repositoryNames)}`,
    '',
    coversLine(cr),
    '',
    ...siblingsPart(proposal, cr, repositoryNames),
    ...(proposal.epicPlan === undefined
      ? []
      : epicPart(workItem, proposal.epicPlan, proposal, cr, repositoryNames)),
  ];
  return `${lines.join('\n').trimEnd()}\n`;
}
