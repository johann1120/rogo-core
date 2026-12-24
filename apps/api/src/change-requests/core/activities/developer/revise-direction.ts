import type { ReviseDirection } from '../../review-protocol/revise-direction.js';

export const DEVELOPER_REVISE_DIRECTION: ReviseDirection = {
  direction:
    'Resolve the review findings by addressing their underlying causes, not just the reported symptoms. Stay within the scope of the requested change. If a fix would significantly expand that scope, report what else is needed and why before doing that work. Apply SOLID and DRY principles throughout. Use your engineering judgment.',
  answers:
    'If a fix depends on a broader decision, answer that finding `blocked` and say what decision is needed. If the reviewer asks for work unrelated to the request, answer it `disputed` with evidence. Carry on with every independent fix that is in scope. Changing a shared helper a finding does not cite, to deliver the requested behaviour, is not itself a scope expansion.',
  citedLocations:
    'The locations a finding cites are evidence of the problem, not the list of files a fix may change.',
};

export const DEVELOPER_REVISE_TOOL_NOTE = [
  `THIS RUN IS A REVISE. ${DEVELOPER_REVISE_DIRECTION.direction}`,
  `${DEVELOPER_REVISE_DIRECTION.answers} ${DEVELOPER_REVISE_DIRECTION.citedLocations}`,
  'Submit your edits to your previous report, not the whole report — `base` exactly as "Your previous work" names it, `edits` by part, a `fixes` row naming the failed entries it fixes for every part you change, and only the answer rows you change.',
  'Rogo merges the edits onto your previous work and judges the whole result with the rules below. Every submit carries every edit: each is merged onto the same base.',
].join('\n');
