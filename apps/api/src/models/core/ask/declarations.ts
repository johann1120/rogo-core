// One declaration owns each Ask purpose's runtime requirements and Model uses metadata.
import { type Wire, wireSchema } from '@rogo/api-schemas';
import { z } from 'zod';

export interface AskPurpose {
  readonly model?: string;
  readonly maxOutputTokens: number;
  readonly maxTurns?: number;
  readonly timeoutMs?: number;
  readonly optionalCalls?: number;
  readonly bytesPerToken?: number;
  readonly argumentBytes?: number;
  readonly needsTools?: true;
  // Failure lines carry only a fixed classification when replies may quote a person's text.
  readonly classifiedFailures?: true;
}

export interface AskDeclaration extends AskPurpose {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly required: boolean;
  readonly accepts: readonly Wire[];
  readonly selection: 'configured' | 'assigned';
  // A migrated purpose must read its retained choice before using its assigned execution.
  readonly readConfiguration?: true;
  readonly requirements: {
    readonly evidenceTools: boolean;
    readonly restrictedTools: boolean;
    readonly disabledProjectSettings: boolean;
  };
}

// A capability requirement never adds a provider protocol. Provider completion sends text on
// every supported wire except System One, which belongs to Decide.
export const TEXT_WIRES: readonly Exclude<Wire, 'system_one'>[] = Object.freeze(
  wireSchema.options.filter((wire): wire is Exclude<Wire, 'system_one'> => wire !== 'system_one'),
);

export type AskDeclarationInput = Omit<AskDeclaration, 'needsTools'>;

const declarationSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]*$/),
    label: z.string().trim().min(1),
    description: z.string().trim().min(1),
    required: z.boolean(),
    accepts: z.array(wireSchema).refine((wires) => new Set(wires).size === wires.length),
    selection: z.enum(['configured', 'assigned']),
    readConfiguration: z.literal(true).optional(),
    requirements: z
      .object({
        evidenceTools: z.boolean(),
        restrictedTools: z.boolean(),
        disabledProjectSettings: z.boolean(),
      })
      .strict(),
    model: z
      .string()
      .regex(/^[^/]+\/.+$/)
      .optional(),
    maxOutputTokens: z.number().int().positive(),
    maxTurns: z.number().int().positive().optional(),
    timeoutMs: z.number().int().positive().optional(),
    optionalCalls: z.number().int().positive().optional(),
    bytesPerToken: z.number().int().min(1).max(3).optional(),
    argumentBytes: z.number().int().min(256).max(4096).optional(),
    classifiedFailures: z.literal(true).optional(),
  })
  .strict()
  .refine((declaration) => declaration.accepts.every((wire) => wire !== 'system_one'), {
    message: 'Ask cannot accept the System One protocol',
  })
  .refine(
    (declaration) =>
      declaration.selection === 'assigned'
        ? declaration.accepts.length === 0
        : declaration.accepts.length > 0,
    {
      message: 'Assigned selection has no provider wires; configured selection declares its wires',
    },
  )
  .refine(
    (declaration) =>
      !declaration.requirements.evidenceTools ||
      (declaration.selection === 'assigned' &&
        declaration.requirements.restrictedTools &&
        declaration.requirements.disabledProjectSettings),
    { message: 'Evidence requires an assigned execution with restricted tools and settings' },
  );

// Each registration is copied and deeply frozen, so callers cannot change policy after startup.
export class AskDeclarationRegistry {
  readonly declarations: readonly AskDeclaration[];
  private readonly byName = new Map<string, AskDeclaration>();

  constructor(declarations: readonly AskDeclarationInput[]) {
    for (const declaration of declarations) {
      declarationSchema.parse(declaration);
      if (this.byName.has(declaration.name))
        throw new Error(`Duplicate Ask purpose '${declaration.name}'`);
      const registered: AskDeclaration = Object.freeze({
        ...declaration,
        accepts: Object.freeze([...declaration.accepts]),
        requirements: Object.freeze({ ...declaration.requirements }),
        ...(declaration.requirements.evidenceTools && { needsTools: true as const }),
      });
      this.byName.set(registered.name, registered);
    }
    this.declarations = Object.freeze([...this.byName.values()]);
  }

  get(name: string): AskDeclaration | null {
    return this.byName.get(name) ?? null;
  }
}

const CONFIGURED = {
  evidenceTools: false,
  restrictedTools: false,
  disabledProjectSettings: false,
};
const EVIDENCE = {
  evidenceTools: true,
  restrictedTools: true,
  disabledProjectSettings: true,
};

const registry = new AskDeclarationRegistry([
  {
    name: 'evidence_summary',
    label: 'Evidence summary',
    description:
      'Extracts relevant facts and uncertainty from completely read evidence fragments when an assessment exceeds one execution. Uses the pinned assessment agent.',
    required: false,
    accepts: [],
    selection: 'assigned',
    requirements: EVIDENCE,
    maxOutputTokens: 400,
    maxTurns: 96,
    timeoutMs: 360_000,
    classifiedFailures: true,
  },
  {
    name: 'change_impact',
    label: 'Change impact judge',
    description:
      "The Dispatcher's judgement: does what landed since a change request's basis affect it, and which step to redo. With no answer a paused change request waiting on it cannot move.",
    required: true,
    accepts: [],
    selection: 'assigned',
    readConfiguration: true,
    requirements: EVIDENCE,
    maxOutputTokens: 1200,
    maxTurns: 96,
    timeoutMs: 360_000,
    classifiedFailures: true,
  },
  {
    name: 'similar_work',
    label: 'Similar work',
    description: '"Already in the list?" under a new work item\'s title.',
    required: true,
    accepts: TEXT_WIRES,
    selection: 'configured',
    requirements: CONFIGURED,
    maxOutputTokens: 800,
  },
  {
    name: 'suggest_functional_areas',
    label: 'Functional area suggestions',
    description: 'The "Suggested" functional areas under the picker of a work item.',
    required: true,
    accepts: TEXT_WIRES,
    selection: 'configured',
    requirements: CONFIGURED,
    maxOutputTokens: 800,
  },
  {
    name: 'plan_fit_judge',
    label: 'Plan fit judge',
    description:
      "Whether each phase of a plan written in Rogo's work units sits in the feature that makes sense for it, each new feature is needed and each work item is one pull request. With no answer a plan is not filed (_plans/plans-in-rogo-work-units.md, Phase 3).",
    required: false,
    accepts: TEXT_WIRES,
    selection: 'configured',
    requirements: CONFIGURED,
    maxOutputTokens: 4000,
  },
  {
    name: 'review_follow_up_summary',
    label: 'Review follow-up summaries',
    description:
      'The short title and plain summary of an out-of-scope review finding filed as a follow-up proposal — the finding itself is kept beneath it.',
    required: false,
    accepts: TEXT_WIRES,
    selection: 'configured',
    requirements: CONFIGURED,
    maxOutputTokens: 600,
    classifiedFailures: true,
  },
  {
    name: 'repository_answer',
    label: 'Repository answer',
    description: 'Combine verified findings from the repositories selected by an operator.',
    required: false,
    accepts: [],
    selection: 'assigned',
    requirements: { ...EVIDENCE, evidenceTools: false },
    maxOutputTokens: 4000,
    timeoutMs: 300_000,
    classifiedFailures: true,
  },
  {
    name: 'ticket_triage',
    label: 'Ticket triage',
    description:
      "Where a ticket on a customer's Tickets board belongs, decided from verified repository findings, and which Development items cover it. With no answer the ticket stays untriaged until the next pass (_docs/features/ticket-triage.md).",
    required: false,
    accepts: [],
    selection: 'assigned',
    readConfiguration: true,
    requirements: EVIDENCE,
    maxOutputTokens: 4000,
    maxTurns: 200,
    timeoutMs: 300_000,
    optionalCalls: 150,
    bytesPerToken: 3,
    argumentBytes: 512,
    classifiedFailures: true,
  },
]);

export const ASK_DECLARATIONS = registry.declarations;

export function askDeclaration(name: string): AskDeclaration | null {
  return registry.get(name);
}
