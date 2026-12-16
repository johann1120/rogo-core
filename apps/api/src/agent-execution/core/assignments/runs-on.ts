// Which KIND of agent may work an activity — read off the activity's declared
// `mode` in the code registry, never off the DB row, which a stack's seed only
// catches up with on its next boot.
//
// An assignment row names an agent, and nothing stops a row from outliving the
// activity it was written for. `phase_planner` became a system activity
// (pipeline-efficiency #3); a stack still carrying its old row on the headless
// dsh agent would run a model on a step whose work is now code, with a prompt
// that no longer exists. That must fail loudly, before the agent starts, not
// quietly spend a model call.
//
//   system activity → the system agent, or Null (the hermetic stand-in that
//                     runs nothing; `remote_ci` lives there by default)
//   agent activity  → anything but the system agent, which has no handler
//                     for it
//
// An activity type the registry does not know (a test fixture) is not judged.
//
// Pure: no ports.

import { activityTypeDefinition } from '../../../change-requests/core/activities/activity-types.js';

export interface AgentKind {
  name: string;
  // `model | human | system | null` — WHO the agent is.
  type: string;
}

// null = this agent may work this activity; otherwise the reason it may not.
export function refusalToWork(activityType: string, agent: AgentKind): string | null {
  const definition = activityTypeDefinition(activityType);
  if (definition === null) return null;
  if (definition.mode === 'system' && agent.type !== 'system' && agent.type !== 'null') {
    return (
      `'${activityType}' is a system activity — deterministic code, no model — and runs on the ` +
      `system agent, never on '${agent.name}' (${agent.type}). Its assignment is stale: point it ` +
      `at the system agent on the Execution page.`
    );
  }
  if (definition.mode === 'agent' && agent.type === 'system') {
    return (
      `'${activityType}' is worked by a model or a person, and the system agent '${agent.name}' ` +
      `has no code for it. Point its assignment at an agent that can work it.`
    );
  }
  return null;
}
