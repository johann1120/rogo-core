// Pure renderer: the validated triage payload → `design/triage.md`.
//
// Code renders the document, the model never writes files (req §2). The
// `design/` subdirectory is what kills the old `analyst.md` collision — all
// three analyst-role activities used to map to one filename — exactly as
// `assessment/` did for intake.

import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { renderDecisions } from '../../../../governance/core/design-decision-driven-governance/index.js';
import { crSubdirRel } from '../../deliverables/index.js';
import { facts, factsInline } from '../render.js';

import type { DesignTriageRouting, SubmitDesignTriageInput } from './schema.js';

const ARTIFACT_TYPE = 'design_triage_doc';

export interface RenderDesignTriageInput {
  crNumber: number;
  crSlug: string;
  crTitle: string;
  payload: SubmitDesignTriageInput;
  routing: DesignTriageRouting;
  // ISO date stamped into any ADR files this triage records.
  today: string;
}

export function renderDesignTriageDocs(input: RenderDesignTriageInput): AgentArtifact[] {
  const dir = crSubdirRel(input.crNumber, input.crSlug, 'design');
  const body = [
    `# Design triage — CR-${String(input.crNumber)} ${input.crTitle}`,
    section('Request', facts(input.payload.request.restated)),
    renderVerdict(input),
    renderRigor(input),
    renderMustCover(input.payload),
    renderAnalyses(input.payload),
    renderRisks(input.payload),
    renderQuestions(input.payload),
    ...(input.payload.scopeProposal ? [renderScope(input.payload)] : []),
  ].join('\n\n');

  return [
    {
      relativePath: `${dir}/triage.md`,
      content: `${body.trimEnd()}\n`,
      artifactType: ARTIFACT_TYPE,
    },
    // req §30 — "record everything, scale only the review": even a minimal
    // verdict still writes the decisions it settled into the shared store,
    // because the next change request has to be able to find them.
    ...renderDecisions(input.crNumber, input.payload.decisions, 'proposed', input.today),
  ];
}

// A parenthesised location, or nothing at all — an empty pair of brackets
// reads as "we looked and found nowhere", which is not what an absent
// optional means.
function at(location: string | undefined): string {
  return location === undefined || location === '' ? '' : ` (${location})`;
}

function section(heading: string, body: string): string {
  return `## ${heading}\n\n${body}`;
}

function renderVerdict(input: RenderDesignTriageInput): string {
  const v = input.payload.verdict;
  const head = `**${v.depth}** (confidence: ${v.confidence})`;
  return section(
    'Verdict',
    v.reason.length === 1 ? `${head} — ${factsInline(v.reason)}` : `${head}\n\n${facts(v.reason)}`,
  );
}

function renderRigor(input: RenderDesignTriageInput): string {
  if (input.payload.rigor.judgedWithoutDeclaredClass) {
    return section(
      'Rigor',
      'No touched area declares a rigor class — depth judged by the analyst.',
    );
  }
  const rows = input.payload.rigor.readings.map(
    (r) => `- ${r.area} — declared rigor: ${r.rigor ?? 'none'}`,
  );
  rows.push('', `Floor applied: ${input.routing.rigorFloor ?? 'none'}`);
  return section('Rigor', rows.join('\n'));
}

function renderMustCover(payload: SubmitDesignTriageInput): string {
  if (payload.mustCover.length === 0) {
    return section('The design must cover', 'Nothing — no obligations beyond the depth verdict.');
  }
  return section(
    'The design must cover',
    payload.mustCover
      .map((item) => `- [ ] ${item.id} — ${item.point}${at(item.location)}`)
      .join('\n'),
  );
}

function renderAnalyses(payload: SubmitDesignTriageInput): string {
  if (payload.requiredAnalyses.length === 0) {
    return section('Required analyses', 'None demanded.');
  }
  return section(
    'Required analyses',
    payload.requiredAnalyses.map((a) => `- **${a.kind}** on ${a.target} — ${a.reason}`).join('\n'),
  );
}

function renderRisks(payload: SubmitDesignTriageInput): string {
  if (payload.risks.length === 0) return section('Risks', 'None identified at triage.');
  return section(
    'Risks',
    payload.risks.map((r) => `- **${r.kind}** at ${r.location} — ${r.risk}`).join('\n'),
  );
}

function renderQuestions(payload: SubmitDesignTriageInput): string {
  const design =
    payload.questions.forDesign.length === 0
      ? 'None — the design has everything it needs.'
      : payload.questions.forDesign
          .map((q) => `- ${q.id} — ${q.question}${at(q.location)}`)
          .join('\n');
  const requester =
    payload.questions.forRequester.length === 0
      ? 'None — nothing here only the requester can answer.'
      : payload.questions.forRequester
          .map(
            (q) =>
              `- ${q.id} — ${q.question} · ${
                q.blocking
                  ? '**blocking**'
                  : `assumes if unanswered: ${q.assumptionIfUnanswered ?? ''}`
              }`,
          )
          .join('\n');
  return [
    section('Questions — design settles', design),
    section('Questions — for the requester', requester),
  ].join('\n\n');
}

function renderScope(payload: SubmitDesignTriageInput): string {
  const proposal = payload.scopeProposal ?? undefined;
  if (proposal === undefined) return '';
  const lines = ['> Proposed to the human — never auto-applied.', ''];
  switch (proposal.verb) {
    case 'split': {
      lines.push('**split** into:');
      for (const slice of proposal.slices) {
        lines.push(
          `- **${slice.title}** — ${slice.rationale} (carries ${slice.requirementIds.join(', ')})`,
        );
      }
      break;
    }
    case 'defer': {
      lines.push(`**defer** until ${proposal.untilEvent}`, '', facts(proposal.reason));
      break;
    }
    case 'decline': {
      lines.push(
        `**decline** — contradicts accepted decision \`${proposal.contradictsDecision}\``,
        '',
        facts(proposal.reason),
      );
      break;
    }
  }
  return section('Scope proposal', lines.join('\n'));
}
