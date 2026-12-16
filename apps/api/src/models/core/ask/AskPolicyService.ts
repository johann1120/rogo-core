// One policy for purpose selection and execution eligibility. Adapters own resolution/transport.

import type { Wire } from '@rogo/api-schemas';
import {
  type EvidenceSupportSummary,
  evidenceSupportSummary,
} from '../../../agent-execution/core/domain/execution-budget.js';
import { modelRefOf, splitModelRef } from '../domain/providers/provider.js';
import type { ModelUse } from '../ports/ModelUses.port.js';
import { askDeclaration } from './declarations.js';
import type {
  CompletionCapabilities,
  CompletionResolutionScope,
  CompletionTarget,
  ICompletionResolver,
  PreparedCompletion,
} from './ports/CompletionResolver.port.js';
import { askPurpose } from './purposes.js';

export const ASSIGNED_ASK_MODEL = 'agent/ask';
export type AskSelection =
  | { readonly from: 'use' | 'purpose' | 'default' | 'assigned'; readonly refs: readonly string[] }
  | { readonly from: 'none'; readonly refs: readonly [] }
  | { readonly from: 'unread'; readonly refs: readonly []; readonly error: unknown };
export interface AskPolicyDeps {
  readonly uses: { get(useId: string): Promise<ModelUse> };
  readonly resolver: ICompletionResolver;
  readonly defaultModel: () => string | null;
}
export type AskExecution =
  | {
      readonly ok: true;
      readonly execution: PreparedCompletion;
      readonly supportPolicy?: EvidenceSupportSummary;
    }
  | {
      readonly ok: false;
      readonly failure: 'route_unread' | 'no_model' | 'evidence_unservable' | 'route_unsupported';
      readonly why: string;
      readonly error?: unknown;
    };
export interface AskEvidenceRequirements {
  readonly evidence: boolean;
  readonly dataOnly: boolean;
}

export function splitAskModel(ref: string): CompletionTarget | null {
  const refParts = splitModelRef(ref);
  return refParts === null
    ? null
    : { route: refParts.providerId.toLowerCase(), model: refParts.servedName };
}
export function askPolicyView(purpose: string) {
  const declared = askDeclaration(purpose);
  return declared === null
    ? undefined
    : { selection: declared.selection, evidenceTools: declared.requirements.evidenceTools };
}

export interface AskConfigurationView {
  readonly selection: 'configured' | 'assigned';
  readonly evidenceTools: boolean;
  readonly supportPolicy?: EvidenceSupportSummary;
  readonly refusal?: string;
}

function evidenceToolProblem(caps: CompletionCapabilities, dataOnly: boolean): string | null {
  if (!caps.evidenceTools)
    return 'needs evidence tools, but the resolved execution cannot host them';
  if (caps.turnCapUnit === null) return 'needs a counted execution budget unit';
  if (dataOnly && !caps.dataOnlyTools)
    return 'the resolved execution cannot host trusted data-only evidence';
  if (!dataOnly && caps.readOnly !== 'held')
    return 'read-capable tools require a checked copy on this execution';
  return null;
}

export class AskPolicyService {
  constructor(private readonly deps: AskPolicyDeps) {}

  modelUseId(purpose: string): string | null {
    return askDeclaration(purpose) === null ? null : `ask.${purpose}`;
  }

  async selection(
    purpose: string,
    signal?: AbortSignal,
    useId = this.modelUseId(purpose),
  ): Promise<AskSelection> {
    const declaration = askDeclaration(purpose);
    if (declaration?.selection === 'assigned') {
      if (declaration.readConfiguration && useId !== null) {
        try {
          await this.readUse(useId, signal);
        } catch (error) {
          return { from: 'unread', refs: [], error };
        }
      }
      return { from: 'assigned', refs: [ASSIGNED_ASK_MODEL] };
    }
    if (useId !== null) {
      try {
        const use = await this.readUse(useId, signal);
        if (use.inactiveReason !== undefined) return { from: 'none', refs: [] };
        const refs = [use.entry, ...use.fallbacks].flatMap((entry) =>
          entry === null ? [] : [modelRefOf(entry)],
        );
        if (use.entry !== null && refs.length > 0) return { from: 'use', refs };
      } catch (error) {
        return { from: 'unread', refs: [], error };
      }
    }
    return this.defaultSelection(purpose);
  }

  defaultSelection(purpose: string): AskSelection {
    const declared = askDeclaration(purpose);
    if (declared?.selection === 'assigned') return { from: 'assigned', refs: [ASSIGNED_ASK_MODEL] };
    const own = askPurpose(purpose).model;
    if (own !== undefined) return { from: 'purpose', refs: [own] };
    const model = this.deps.defaultModel();
    return model === null
      ? { from: 'assigned', refs: [ASSIGNED_ASK_MODEL] }
      : { from: 'default', refs: [model] };
  }

  forQuestion(purpose: string, selected: AskSelection): AskSelection {
    if (selected.from === 'unread') return selected;
    return askDeclaration(purpose)?.selection === 'assigned'
      ? this.defaultSelection(purpose)
      : selected;
  }

  async execution(
    purpose: string,
    ref: string,
    requirements?: AskEvidenceRequirements,
    scope?: CompletionResolutionScope,
  ): Promise<AskExecution> {
    const target = splitAskModel(ref);
    if (target === null)
      return { ok: false, failure: 'no_model', why: 'not a <provider>/<model> ref' };
    let execution: PreparedCompletion | null;
    try {
      execution = await this.deps.resolver.prepare(target, scope);
    } catch (error) {
      return {
        ok: false,
        failure: 'route_unread',
        why: 'the route or assignment could not be read',
        error,
      };
    }
    if (execution === null)
      return {
        ok: false,
        failure: 'no_model',
        why: 'no wired model route or headless model assignment',
      };
    const why =
      this.capabilityProblem(purpose, execution.capabilities, requirements) ??
      execution.fallbackCapabilities
        ?.map((caps, index) => {
          const problem = this.capabilityProblem(purpose, caps, requirements);
          return problem === null ? null : `fallback ${String(index + 1)}: ${problem}`;
        })
        .find((problem) => problem !== null) ??
      null;
    return why === null
      ? {
          ok: true,
          execution,
          ...(requirements?.evidence || askDeclaration(purpose)?.requirements.evidenceTools
            ? {
                supportPolicy: evidenceSupportSummary(askPurpose(purpose), execution.limits ?? [], {
                  unit: execution.capabilities.turnCapUnit,
                  contextWindow: execution.capabilities.contextWindow,
                }),
              }
            : {}),
        }
      : {
          ok: false,
          failure:
            requirements?.evidence || askDeclaration(purpose)?.requirements.evidenceTools
              ? 'evidence_unservable'
              : 'route_unsupported',
          why,
        };
  }

  capabilityProblem(
    purpose: string,
    caps: CompletionCapabilities,
    evidence?: AskEvidenceRequirements,
  ): string | null {
    const declaration = askDeclaration(purpose);
    const requirements = declaration?.requirements;
    const needsEvidence = requirements?.evidenceTools === true || evidence?.evidence === true;
    if (declaration?.selection === 'assigned' && caps.selection !== 'assigned')
      return 'needs evidence tools on the assigned Ask agent; provider models cannot be selected';
    const toolProblem = needsEvidence
      ? evidenceToolProblem(caps, evidence?.dataOnly !== false)
      : null;
    if (toolProblem !== null) return toolProblem;
    if ((needsEvidence || requirements?.restrictedTools) && !caps.restrictedTools)
      return 'the resolved execution cannot disable built-in tools';
    if ((needsEvidence || requirements?.disabledProjectSettings) && !caps.disabledProjectSettings)
      return 'the resolved execution cannot disable project settings';
    if (caps.wire !== null && declaration !== null && !declaration.accepts.includes(caps.wire))
      return `the purpose does not accept '${caps.wire}'`;
    return null;
  }

  async configurationView(purpose: string): Promise<AskConfigurationView | undefined> {
    const declared = askPolicyView(purpose);
    if (!declared?.evidenceTools) return declared;
    if (askDeclaration(purpose)?.readConfiguration) {
      const selected = await this.selection(purpose);
      if (selected.from === 'unread')
        return {
          ...declared,
          supportPolicy: evidenceSupportSummary(askPurpose(purpose), [], {
            unit: null,
            contextWindow: null,
          }),
          refusal:
            'The retained model-use configuration could not be read; no execution is selected.',
        };
    }
    const resolved = await this.execution(purpose, ASSIGNED_ASK_MODEL);
    if (resolved.ok)
      return {
        ...declared,
        ...(resolved.supportPolicy === undefined ? {} : { supportPolicy: resolved.supportPolicy }),
      };
    return {
      ...declared,
      supportPolicy: evidenceSupportSummary(askPurpose(purpose), [], {
        unit: null,
        contextWindow: null,
      }),
      refusal: resolved.why,
    };
  }

  providerChoiceProblem(purpose: string, hasChoice: boolean): string | null {
    const declaration = askDeclaration(purpose);
    return hasChoice && declaration?.selection === 'assigned'
      ? `${declaration.label} needs evidence tools and uses the Ask agent assigned on Activities; provider models cannot be selected.`
      : null;
  }

  acceptsWire(purpose: string, wire: Wire): boolean {
    return askDeclaration(purpose)?.accepts.includes(wire) ?? false;
  }

  private readUse(useId: string, signal?: AbortSignal): Promise<ModelUse> {
    if (signal === undefined) return this.deps.uses.get(useId);
    if (signal.aborted) return Promise.reject(new Error('aborted before the use was read'));
    return new Promise((resolve, reject) => {
      const aborted = () => {
        reject(new Error('aborted while the use was read'));
      };
      signal.addEventListener('abort', aborted, { once: true });
      this.deps.uses
        .get(useId)
        .then(resolve, reject)
        .finally(() => {
          signal.removeEventListener('abort', aborted);
        });
    });
  }
}
