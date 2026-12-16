// Where each activity of a `cr:test` CR runs (split out of `cr-test.ts`, post-deploy-bench B.1 and
// 0.4): the per-CR pin rule, pure. `cr-test.ts` reads the agents, activities and assignments from
// the api and writes the pins this returns at the change request's scope — never the repository's
// or the global defaults (`changeRequestScope`).
//
// Precedence, highest first, for one activity:
//   1. the scenario scripts its verdict              → the `human` agent (a ticket parks for it)
//   2. the run names it (`--agent <activity>=<a>`)   → that agent: a model profile's handoff
//   3. the scenario names it (`agents`)              → that agent
//   4. it already runs headless, no level-keyed row escalates it and `repin` does not name it
//                                                    → left alone
//   5. it sits on the null agent and `repin` does not name it → left alone (inert, not woken)
//   6. otherwise → the role pair: `reviewer` for a reviewer, `producer` else (`--producer` /
//      `--reviewer` in place of the scenario's `headless` pair)

export interface AgentRow {
  id: string;
  name: string;
  type: string;
  isActive: boolean;
  mode: string | null;
}

export interface ActivityRow {
  activityType: string;
  mode: string;
  role: string;
  isActive: boolean;
}

export interface PinTargets {
  producer: AgentRow;
  reviewer: AgentRow;
  human: AgentRow | undefined;
  scripted: string[];
  repin: string[];
  // `--agent`, resolved: activity type → the agent this run names for it (rule 2).
  runAgents: Map<string, AgentRow>;
  // `scenario.agents`, resolved: activity type → the agent it must run on (rule 3).
  byActivity: Map<string, AgentRow>;
  // Activity types carrying a level-keyed assignment that does NOT run headless.
  levelEscalating: Set<string>;
}

// An agent runs headless when its own `mode` says so. The no-model agents (null, system, human)
// and both interactive modes do not.
export function runsHeadless(agent: AgentRow): boolean {
  return agent.mode === 'headless';
}

/** The scope every `cr:test` pin is written at: this CR alone. */
export function changeRequestScope(crId: string): {
  scopeLevel: 'change_request';
  scopeId: string;
} {
  return { scopeLevel: 'change_request', scopeId: crId };
}

// Where one activity goes for this CR (the precedence above), or nowhere (null).
//
// "Already headless" is a claim about the row in force RIGHT NOW, and the resolve endpoint answers
// it for the CR's told assurance level — which, before the triage has run, is none. So an activity
// whose level-keyed row escalates it (the rig ships `solution_architect` at level 3 on the
// own-editor user_session agent) resolved as headless here and then parked a human ticket the
// moment the triage escalated, blocking the CR mid-run. Scope beats the level in the cascade, so a
// change_request-scoped every-level pin is what holds — but only if we bother to write one.
export function pinTargetFor(
  activity: ActivityRow,
  current: AgentRow,
  t: PinTargets,
): AgentRow | null {
  if (t.scripted.includes(activity.activityType) && t.human !== undefined) return t.human;
  // An explicit per-activity agent wins over every rule below: the run or the scenario named this
  // step's model out loud, so neither "already headless" nor the null-agent guard may talk it out
  // of it. The run's (a profile's) beats the scenario's: the profile is what is being measured.
  const named = t.runAgents.get(activity.activityType) ?? t.byActivity.get(activity.activityType);
  if (named !== undefined) return named;
  const escalates = t.levelEscalating.has(activity.activityType);
  if (runsHeadless(current) && !escalates && !t.repin.includes(activity.activityType)) return null;
  // An activity the rig deliberately left on the NULL agent is inert — it auto-approves and calls
  // no model. It is not headless, so without this it falls past the guard above and gets pinned to
  // a real, BILLED agent by role alone: `refutation` was silently running on the Claude reviewer
  // on every cr:test run, and nobody chose that. Only an explicit `repin` may wake an inert step;
  // the scenario has to say so out loud.
  if (current.type === 'null' && !t.repin.includes(activity.activityType)) return null;
  return activity.role === 'reviewer' ? t.reviewer : t.producer;
}

/** A named agent this stack cannot run a step on: missing, inactive or not headless. */
export class AgentUnavailableError extends Error {
  constructor(
    readonly field: string,
    readonly agent: string,
    readonly why: string,
    // The activity the name was for, when it was for one (`agents.<activity>`, `--agent`).
    readonly activity: string | null,
  ) {
    super(`${field} names agent "${agent}", which ${why}`);
    this.name = 'AgentUnavailableError';
  }
}

// `field` is where the name came from — `headless.producer`, `agents.<activityType>`,
// `--agent <activityType>` — so a bad name says which line or flag to fix.
export function headlessAgentNamed(
  agents: readonly AgentRow[],
  name: string,
  field: string,
  activity: string | null = null,
): AgentRow {
  const found = agents.find((a) => a.name === name);
  if (found === undefined) throw new AgentUnavailableError(field, name, 'does not exist', activity);
  if (!found.isActive) throw new AgentUnavailableError(field, name, 'is inactive', activity);
  if (!runsHeadless(found)) {
    throw new AgentUnavailableError(
      field,
      name,
      `does not run headless (type ${found.type})`,
      activity,
    );
  }
  return found;
}
