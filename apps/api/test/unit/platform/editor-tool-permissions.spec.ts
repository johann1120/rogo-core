// An editor act runs as the person, so the editor must ask before every catalog act. Reads do
// not ask. Keep the tracked Claude Code rules exhaustive as the shared catalog grows.

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerCrToolset } from '../../../src/change-requests/features/agent-interface/mcp.routes.js';
import { EDITOR_TOOLS } from '../../../src/infrastructure/editor-tools.js';
import { repositoryQuestionTools } from '../../../src/models/features/repository-questions/tools.js';
import { registerEditorTools } from '../../../src/platform/core/agent-toolsets/EditorTools.port.js';
import {
  resetToolsets,
  toolsets,
} from '../../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { registerProductToolset } from '../../../src/product/features/agent-interface/tools.js';
import { registerBotToolsets } from '../../../src/run-insights/features/bot-tools/mcp.routes.js';
import { registerWorkToolset } from '../../../src/work-tracking/features/agent-interface/mcp.routes.js';

// Phase 0.3: the existing acts stay present as the catalog grows.
const BASELINE_ACTS = [
  'act',
  'allow_together',
  'answer_ask',
  'answer_ticket',
  'approve',
  'bench_cancel',
  'bench_start',
  'cancel_cr',
  'cancel_session',
  'convert_to_epic',
  'cr_hotfix',
  'delete_draft',
  'design_review_verdict',
  'dismiss',
  'draft_from_attachment',
  'edit_draft',
  'edit_work_item',
  'finding_decide',
  'finding_propose',
  'intake_answer',
  'intake_approve',
  'intake_cancel',
  'intake_close',
  'intake_comment',
  'intake_continue_as_epic',
  'intake_create',
  'intake_decide_shape',
  'intake_message',
  'intake_rerun',
  'intake_restart',
  'intake_resume',
  'intake_skip',
  'link_change_request',
  'mark_done',
  'order_after',
  'pause_cr',
  'reconcile_cr',
  'recover_cr',
  'redo_from_step',
  'reject',
  'release_preview_lease',
  'remove_order',
  'resolve_conflict',
  'restart_cr',
  'resume_cr',
  'retro_follow_up',
  'retro_run',
  'retry_step',
  'revoke_permission',
  'run_ask',
  'set_areas',
  'set_status',
  'start_anyway',
  'start_cr',
  'start_ready_draft',
  'unlink_change_request',
  'withdraw_request',
  'work_item_create',
  'work_item_delete',
  'work_item_duplicate',
  'work_item_propose',
] as const;

const SERVERS = ['rogo-local', 'rogo-local-auth', 'rogo-develop', 'rogo-prod'];

const settings = JSON.parse(
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- this repository's tracked permission settings.
  readFileSync(new URL('../../../../../.claude/settings.json', import.meta.url), 'utf8'),
) as { permissions: { ask: string[] } };

beforeEach(() => {
  resetToolsets();
  registerCrToolset();
  registerWorkToolset();
  registerEditorTools(EDITOR_TOOLS);
  registerBotToolsets();
  registerProductToolset(repositoryQuestionTools());
});

afterEach(() => {
  resetToolsets();
});

describe('editor tool permissions', () => {
  it('retains the baseline catalog acts', () => {
    const acts = toolsets().flatMap((set) =>
      set.tools.filter((tool) => tool.effect === 'act').map((tool) => tool.name),
    );
    expect(acts).toEqual(expect.arrayContaining([...BASELINE_ACTS]));
  });
  it.each(SERVERS)('%s asks for every catalog act, a file saved here, and no read', (server) => {
    const acts = new Set([
      'file_download',
      ...toolsets().flatMap((toolset) =>
        toolset.tools.filter((tool) => tool.effect === 'act').map((tool) => tool.name),
      ),
    ]);
    const prefix = `mcp__${server}__`;
    expect(
      settings.permissions.ask
        .filter((rule) => rule.startsWith(prefix))
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual([...acts].map((name) => `${prefix}${name}`).toSorted((a, b) => a.localeCompare(b)));
  });

  it('contains only the four Rogo servers and no duplicate rules', () => {
    expect(new Set(settings.permissions.ask).size).toBe(settings.permissions.ask.length);
    expect(
      settings.permissions.ask.every((rule) =>
        SERVERS.some((server) => rule.startsWith(`mcp__${server}__`)),
      ),
    ).toBe(true);
  });
});
