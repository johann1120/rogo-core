import type { StopPointSource } from '@rogo/api-schemas';
// Starting a change request's Temporal workflow, and the seed a cr:test run
// starts it from — `cr-page`.

import type { FrozenSettings } from '../../../../platform/core/domain/settings/frozen.js';
import type { StopAfter } from '../stop-point.js';
import type { ScopeContext, WorkflowDefinitionRow } from '../workflow.js';

export interface CrWorkflowInput {
  changeRequestId: string;
  correlationId: string;
  // Phase 9b — the RESOLVED definitions are snapshotted into the input at
  // start (the client/starter resolves them), mirroring Temporal's DSL-
  // interpreter samples. The workflow never re-fetches, so a later DB edit to
  // a definition can't change the command shape of an in-flight execution
  // (determinism — https://docs.temporal.io/workflow-definition).
  definition: WorkflowDefinitionRow;
  phaseDefinition: WorkflowDefinitionRow;
  // sha256 of the two definitions above (Phase 6); the CR row records the
  // same value at /start and redo refuses when they differ. Optional only
  // because histories from before it exist.
  definitionHash?: string;
  scopeContext: ScopeContext;
  // This run continues the progress the CR store holds (one-cr-store 8.3): a continue-as-new or a
  // recovery's restart, which wrote it there first. The run reads it through an activity; the input
  // carries ids only, never the state. Absent: a fresh start, which moves on from the stored draft.
  continues?: true;
  // The settings registry (_plans/settings-registry/settings-registry.md, 1.3
  // and 3.1): the change request's change-request policy values, taken at
  // start and kept on its row (`change_requests.settings_snapshot`).
  // Activities, the api and hosted sessions read the row by change-request id
  // (IFrozenSettings). Workflow code reads one thing from it: the timeouts of
  // the agent-step and panel-member proxies, through `frozenValue`
  // (_plans/settings-registry/step-execution-limits.md 2.1 — overrules
  // settings-registry.md's "proxy options stay hard-coded"); without it they
  // are the code defaults. A timeout is not part of Temporal's determinism
  // check, so histories without it replay unchanged.
  settings?: FrozenSettings;
  // A restarted run (_plans/change-request-agent-interface.md 4.4, `recover_cr`): its generation
  // (1 for the first restart) and the run it replaces. The generation scopes the run's event ids
  // and activity record ids (`domain/workflow-generation.ts`) so they never repeat the old run's.
  // Absent on every first run. Data only: no command, so histories without it replay unchanged.
  generation?: number;
  restartOf?: string;
  // The stop point the start admission gave it (_plans/mvp-rework/10-cr-orchestration.md): the run
  // waits after that step's review gate until it is released into implementation. Absent: no stop
  // (the setting at `none`, an exempt start, every run from before it). Data only.
  stopAfter?: StopAfter;
  stopSource?: StopPointSource;
  // The run this start opens or continues (_plans/activity-data-model.md): `cr_runs.number`, 1 on
  // a first start, the next on a start-over; a continuation and a later-step recovery carry the
  // seed's. Absent on every start from before run history. Data only.
  run?: number;
}

export interface StartCrWorkflowResult {
  workflowId: string;
  correlationId: string;
}
