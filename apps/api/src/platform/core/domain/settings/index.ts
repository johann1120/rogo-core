// The settings registry's one list (_plans/settings-registry/settings-registry.md, 2.1): every
// declaration file's exports, collected and checked at import. A new setting is one more export
// from its functional area's file; a new functional area's file is one more import here.
//
// Pure: no ports, no env, no I/O.

import * as agentApprovals from './agent-approvals.js';
import * as agentInterface from './agent-interface.js';
import * as ask from './ask.js';
import * as assignments from './assignments.js';
import * as attachments from './attachments.js';
import * as botHooks from './bot-hooks.js';
import * as codeMap from './code-map.js';
import * as crTestRig from './cr-test-rig.js';
import * as decide from './decide.js';
import * as design from './design.js';
import * as dispatcher from './dispatcher.js';
import * as eventsPlumbing from './events-plumbing.js';
import * as harnesses from './harnesses.js';
import * as inFlight from './in-flight.js';
import * as intake from './intake.js';
import { assertSettingsConsistent, indexSettings } from './list.js';
import * as observability from './observability.js';
import * as planning from './planning.js';
import * as productSubjects from './product-subjects.js';
import * as productTickets from './product-tickets.js';
import * as reviewAndShip from './review-and-ship.js';
import * as runAnalysis from './run-analysis.js';
import * as runAudit from './run-audit.js';
import * as runRecord from './run-record.js';
import * as runRetrospectives from './run-retrospectives.js';
import * as sessions from './sessions.js';
import type { TunableSetting } from './setting.js';
import * as targetChat from './target-chat.js';
import * as traces from './traces.js';
import * as workAgentInterface from './work-agent-interface.js';
import * as workflow from './workflow.js';

const DECLARATION_FILES: readonly Readonly<Record<string, TunableSetting>>[] = [
  dispatcher,
  planning,
  productSubjects,
  productTickets,
  reviewAndShip,
  // The env variables of 6.2 (1.6): each stays a layer under a database override.
  agentApprovals,
  agentInterface,
  ask,
  assignments,
  attachments,
  botHooks,
  codeMap,
  crTestRig,
  decide,
  eventsPlumbing,
  harnesses,
  inFlight,
  intake,
  observability,
  runAnalysis,
  runAudit,
  runRecord,
  runRetrospectives,
  sessions,
  design,
  targetChat,
  traces,
  workAgentInterface,
  workflow,
];

export const SETTINGS: readonly TunableSetting[] = Object.freeze(
  DECLARATION_FILES.flatMap((file) => Object.values(file)),
);

assertSettingsConsistent(SETTINGS);

export const SETTINGS_INDEX = indexSettings(SETTINGS);

// The declaration whose current key this is; undefined for a former or unknown key.
export function settingByKey(key: string): TunableSetting | undefined {
  return SETTINGS_INDEX.byKey(key);
}

// Every declaration an override stored under `storedKey` belongs to (1.9): `[it]` for a current
// key, each claiming declaration for a former one (several for a split), empty for an undeclared one.
export function declarationsFor(storedKey: string): readonly TunableSetting[] {
  return SETTINGS_INDEX.declarationsFor(storedKey);
}

// Whether a declaration carries this as its current key.
export function isDeclaredKey(key: string): boolean {
  return SETTINGS_INDEX.byKey(key) !== undefined;
}
