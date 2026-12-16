// The design_triage activity type, declared in code (doc-catalog decision
// 2026-09-01) — see `activity-types.ts` for the registry contract.

import type { ActivityTypeDefinition } from '../definition.js';

export const designTriage: ActivityTypeDefinition = {
  type: 'design_triage',
  displayName: 'Design Triage',
  mode: 'agent',
  role: 'analyst',
  outputShape: 'structured',
  structuredContract: 'design_triage@1',
  stage: 'design',
  takesTargetFirst: true,
  live: true,
  // A short structured verdict — length is the only shared rule it needs.
  leadBlocks: ['deliver-by-submitting.md'],
  promptBlocks: ['rogo-files.md', 'deliverable-length.md', 'lists-not-paragraphs.md'],
  // request-intake §8.3 / functionality-map plan: design consumes the intake
  // output set (assessment/*.md — requirements, decisions, scope, areas, …).
  contextRequirements: [
    { kind: 'documents', mode: 'resolve' },
    { kind: 'requirements_doc' },
    { kind: 'assessment_docs' },
    // The intake payload itself, not just its rendered docs: the triage gate
    // checks area classifications and requirement ids against it.
    { kind: 'prior_output', activity_type: 'request_intake' },
    { kind: 'decision_memory' },
    // No `read_scope`: the areas' files are asked for by area through `area_files`
    // (model-step-tools 9.5). Inline, the listing was 108–2000 paths — 315,596 characters of
    // CR-23's 372 KB prompt, a README note, because two areas cover everything.
  ],
  // The triage decides how much design process the change needs — process
  // first, with enough architecture to judge blast radius.
  concerns: ['process', 'architecture'],
};
