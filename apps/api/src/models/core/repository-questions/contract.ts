import { z } from 'zod';
import {
  buildSubmitTool,
  DraftState,
  type FeatureContract,
  READ_ONLY_DISALLOWED_TOOLS,
  toolWireName,
} from '../../../change-requests/core/structured-contract/index.js';
import type { RepositoryCitation, RepositoryQuestion } from '../ports/RepositoryQuestions.port.js';

const schema = z.object({
  status: z.enum(['supported', 'negative', 'unavailable']),
  finding: z.string().trim().min(1).max(2400),
  uncertainty: z.string().max(800),
  evidence: z
    .array(
      z.object({
        path: z.string().min(1).max(512),
        fromLine: z.number().int().positive(),
        toLine: z.number().int().positive(),
      }),
    )
    .max(16),
});
type Finding = z.infer<typeof schema>;
const serverName = 'repository';
const submitTool = 'submit_finding';
const id = 'repository_question@1';

export function findingContract(
  verified: (citation: RepositoryCitation) => boolean,
  attachments: RepositoryQuestion['attachments'] = [],
  signal?: AbortSignal,
): FeatureContract<Finding, null> {
  return {
    runs: 'feature',
    id,
    activityType: 'repository_question',
    serverName,
    submitTool,
    schema,
    buildTools(input) {
      const state = new DraftState<Finding>(id);
      const submit = buildSubmitTool<Finding>({
        contract: { schema, submitTool },
        description: 'Report a finding with exact line ranges you have read.',
        inputSchemaShape: schema.shape,
        state,
        mergeDraft: input.mergeDraft,
      });
      const tools = attachments.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema.shape,
        handler: (args: Record<string, unknown>) => tool.read(tool.inputSchema.parse(args), signal),
      }));
      return { state, sessionTools: { serverName, tools: [...tools, submit] } };
    },
    buildGateContext: () => Promise.resolve(null),
    gate(payload) {
      if (payload.status !== 'unavailable' && payload.evidence.length === 0)
        return 'Read and cite supporting lines.';
      return payload.evidence.every((citation) => verified(citation))
        ? null
        : 'Cite only exact paths and line ranges returned by a successful read.';
    },
    render: () => [],
    scenarios: ['minimal', 'full'],
    nullPayload: () => ({
      status: 'unavailable',
      finding: 'No model assigned',
      uncertainty: 'No session',
      evidence: [],
    }),
    toOutput: (payload) => ({
      shape: 'structured',
      summary: payload.status,
      contractId: id,
      payload,
      documents: [],
    }),
    allowedTools: [
      'Read',
      'Grep',
      'Glob',
      ...attachments.map((t) => toolWireName(serverName, t.name)),
      toolWireName(serverName, submitTool),
    ],
    disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
    stepTools: [],
  };
}
