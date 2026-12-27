// Every host describes the accepted submission with the same run identities and source receipts.
import type { HeadlessRunCaps } from '../../../../agent-execution/core/domain/agent.js';
import { completionDeliveryDigests } from '../../doer-reviewer/completion-facts.js';
import { NO_SUBMITS, type SubmitEvidence } from '../../domain/submit-evidence.js';
import { toolWireName } from '../contract.js';
import type { ObtainInput } from '../engine.js';
import type { CompletionContext, CompletionTrigger } from './completion-check.js';

export function completionContextOf(
  input: ObtainInput,
  options: {
    trigger: CompletionTrigger;
    limits: HeadlessRunCaps;
    submitted?: unknown;
    gateContext?: unknown;
    submits?: SubmitEvidence;
    finalText?: string;
    followUpsSent?: readonly string[];
  },
): CompletionContext {
  const { context, spec, session, definition } = input;
  const validation = session.state.validationRecord?.();
  return {
    trigger: options.trigger,
    limits: options.limits,
    activityType: context.activityType,
    submitTool: toolWireName(spec.contract.serverName, spec.contract.submitTool),
    submitted: options.submitted === undefined ? session.state.submitted() : options.submitted,
    gateContext:
      options.gateContext === undefined
        ? (session.acceptedGateContext?.() ?? input.gateContext)
        : options.gateContext,
    rejections: session.state.rejections(),
    submits: options.submits ?? NO_SUBMITS,
    finalText: options.finalText ?? '',
    followUpsSent: [...(options.followUpsSent ?? [])],
    ...(validation !== undefined && { validation }),
    run: {
      canAskPerson: session.personAsk !== undefined && (session.personAsk.available?.() ?? true),
      stepParameters: context.stepParameters,
      priorOutputs: context.priorOutputs,
      ...('upstreamRead' in context && {
        deliveryDigests: completionDeliveryDigests(context.upstreamRead.reads),
      }),
      ...(definition !== undefined && { definition }),
      ...('stepKey' in context && { stepKey: context.stepKey }),
      ...('activityRecordId' in context && { activityRecordId: context.activityRecordId }),
      ...('changeRequestId' in context && { changeRequestId: context.changeRequestId }),
      ...('phaseId' in context && { phaseId: context.phaseId }),
      ...('generation' in context && { generation: context.generation }),
      ...('completionPolicy' in context && { completionPolicy: context.completionPolicy }),
      ...('upstream' in context && { upstream: context.upstream }),
      ...('reviewed' in context && { reviewed: context.reviewed }),
    },
  };
}
