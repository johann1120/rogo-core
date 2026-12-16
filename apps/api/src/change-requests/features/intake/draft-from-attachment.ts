// Draft a request from an attached file (intake detailed design Phase 5;
// _plans/target-chat-and-attachments.md, 2.4): what `POST /intake/draft-from-attachment` does, and
// the change request agent interface's draft tool (_plans/change-request-agent-interface.md, 4.8).
//
// The file is already stored, as an attachment (`POST /api/attachments`), so a drafting failure
// never loses it. A text file is drafted from by the model when `draft` asks for it; anything else
// answers a note saying the analyst will read it.

import {
  type DraftFromAttachmentBody,
  type DraftFromAttachmentResponse,
  isAttachmentImage,
} from '@rogo/api-schemas';

import { agentConfigFromProfile } from '../../../agent-execution/core/domain/mapAgentToConfig.js';
import { INTAKE_DRAFT_PROFILE } from '../../../agent-execution/core/domain/profile-catalog.js';
import { getHeadlessRunner } from '../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { env } from '../../../env.js';
import { getLogger } from '../../../logger.js';
import { frozenValue } from '../../../platform/core/domain/settings/frozen.js';
import { ACP_MAX_UPSTREAM_RETRIES } from '../../../platform/core/domain/settings/harnesses.js';
import { getSettings } from '../../../platform/core/ports/Settings.port.js';
import { getAttachments } from '../../../work-tracking/core/ports/Attachments.port.js';
import {
  buildDraftPrompt,
  cleanDraft,
  DRAFT_SYSTEM_PROMPT,
  type DroppedArtifact,
  planArtifactDraft,
} from '../../core/intake/entry/draftFromArtifact.js';

// The one caller that reaches a runner with NO Agent row in scope. It names a
// catalog profile like everything else does (execution-profiles Phase 4) —
// which is what retired the `env.ANTHROPIC_API_KEY ? 'api_key' : 'subscription'`
// sniff that used to sit on the last line: a credential guessed from which env
// var happened to be set, for a call that had no way to say what it wanted.
async function draftWithModel(source: DroppedArtifact, customerId: string): Promise<string> {
  const profile = agentConfigFromProfile(INTAKE_DRAFT_PROFILE, {
    id: 'intake-draft',
    name: 'intake-draft',
    type: 'model',
  });
  if (profile.model === null || profile.authMode === null) {
    throw new Error(
      `Execution profile '${INTAKE_DRAFT_PROFILE}' names no ${profile.model === null ? 'model' : 'authMode'} — it cannot run a draft.`,
    );
  }
  const captured = await getSettings().snapshot({ level: 'customer', id: customerId });
  const result = await getHeadlessRunner(profile.harness).run({
    maxUpstreamRetries: frozenValue(captured, ACP_MAX_UPSTREAM_RETRIES),
    prompt: buildDraftPrompt(source),
    // Drafting reads only the prompt — it must not touch a repository.
    cwd: env.DATA_DIR,
    systemPromptAppend: DRAFT_SYSTEM_PROMPT,
    model: profile.model,
    authMode: profile.authMode,
    // Intake's draft: on ANTHROPIC_API_KEY when `apiKeyFor` lists it (claude-api-key-per-use).
    apiKeyUse: 'intake',
    ...(profile.maxTurns !== null && { maxTurns: profile.maxTurns }),
    ...(profile.effort !== null && { effort: profile.effort }),
    identity: { purpose: 'draft_from_attachment' },
  });
  getLogger().info(
    {
      model: profile.model,
      stopReason: result.stopReason,
      numTurns: result.numTurns,
      replyChars: result.finalText.length,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      costUsd: result.totalCostUsd,
    },
    'intake.draft_from_attachment.drafted',
  );
  return result.finalText;
}

// The draft, or null when the customer has no such attachment (the route answers 404).
export async function draftFromAttachment(
  input: DraftFromAttachmentBody,
): Promise<DraftFromAttachmentResponse | null> {
  const { customerId, attachmentId, draft } = input;
  const found = await getAttachments().read(attachmentId);
  if (found?.file.customerId !== customerId) return null;
  const { file, content } = found;
  const source: DroppedArtifact = {
    filename: file.filename,
    contentType: file.contentType,
    ...(!isAttachmentImage(file.contentType) &&
      file.contentType !== 'application/pdf' && { text: content.toString('utf8') }),
  };

  const { needsModel, draft: planned } = planArtifactDraft(source);
  let drafted = planned;
  if (needsModel && draft) {
    try {
      drafted = cleanDraft(await draftWithModel(source, customerId), source);
    } catch (error) {
      // The FILE is safe — only the drafting failed. Say so and let the owner
      // write the request; never drop the upload because the model was down.
      getLogger().warn({ attachmentId, err: error }, 'intake.draft_from_attachment.failed');
      drafted = {
        note: `Stored "${file.filename}", but could not draft a request from it. Describe the change yourself — the analyst will read the file during the interview.`,
      };
    }
  }

  return {
    attachmentId: file.id,
    filename: file.filename,
    ...(drafted.request !== undefined && { request: drafted.request }),
    ...(drafted.note !== undefined && { note: drafted.note }),
  };
}
