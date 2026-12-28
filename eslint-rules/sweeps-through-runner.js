// Only scheduling mechanics and explicitly scoped lease/run lifetimes may own intervals.
// Process maintenance belongs to startSweep, whose stop/drain and execution frame are shared.
const INTERVAL_OWNERS = new Map([
  ['shared/infrastructure/git/ReadOnlyWorktrees.ts', 'One active checkout lease heartbeat.'],
  ['run-context.ts', 'The process SweepRunner timer adapter.'],
  [
    'platform/infrastructure/observability/NodeRuntimeSource.ts',
    'One runtime sampler, started/stopped with process diagnostics.',
  ],
  [
    'platform/core/agent-approvals/ApprovalService.ts',
    'A single outstanding approval wait, not process maintenance.',
  ],
  [
    'models/infrastructure/agents/subscriptions/slots.ts',
    'One held subscription slot lease heartbeat.',
  ],
  [
    'models/infrastructure/agents/subscriptions/SubscriptionChatSlots.ts',
    'One held chat slot lease heartbeat.',
  ],
  [
    'agent-execution/infrastructure/agents/sessions/SessionLeaseHolder.ts',
    'One hosted session lease heartbeat.',
  ],
  [
    'agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.ts',
    'One harness run leash/nudge lifetime.',
  ],
  ['dispatch/core/background/claim-heartbeat.ts', 'One claimed assessment job lease heartbeat.'],
  [
    'change-requests/infrastructure/temporal/activities/attempt-lifecycle.ts',
    'One Temporal activity attempt heartbeat (execute-activity, the base run).',
  ],
  [
    'change-requests/infrastructure/temporal/activities/run-ask-sandbox.ts',
    'One sandbox activity heartbeat.',
  ],
  [
    'change-requests/core/step-in/intervention-watch.ts',
    'One active agent run intervention watch.',
  ],
  ['change-requests/core/pipeline/base-conflict/propose.ts', 'One proposal claim lease heartbeat.'],
  ['platform/features/middleware/site-stream.ts', 'One held site event stream heartbeat.'],
]);
const propertyName = (node) => (node.computed ? node.property.value : node.property.name);
export default {
  meta: {
    type: 'problem',
    docs: { description: 'Process sweeps schedule through the shared SweepRunner.' },
    schema: [],
    messages: {
      interval:
        'Register process maintenance through startSweep; only documented per-run lease/watch lifetimes may own intervals.',
    },
  },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/');
    if ([...INTERVAL_OWNERS.keys()].some((path) => filename.endsWith(`/apps/api/src/${path}`)))
      return {};
    const aliases = new Set(['setInterval']);
    return {
      ImportDeclaration(node) {
        if (
          !['node:timers', 'timers', 'node:timers/promises', 'timers/promises'].includes(
            node.source.value,
          )
        )
          return;
        for (const specifier of node.specifiers) {
          if (specifier.imported?.name === 'setInterval') aliases.add(specifier.local.name);
        }
      },
      CallExpression(node) {
        const callee = node.callee;
        if (
          (callee.type === 'Identifier' && aliases.has(callee.name)) ||
          (callee.type === 'MemberExpression' && propertyName(callee) === 'setInterval')
        ) {
          context.report({ node, messageId: 'interval' });
        }
      },
    };
  },
};
