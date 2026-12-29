import type { EDITOR_TOOL_INPUTS, EditorToolName } from '@rogo/api-schemas';
import type { z } from 'zod';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { PersonViaModelActor } from '../../../shared/core/domain/actor.js';

export interface EditorTool<N extends EditorToolName> {
  readonly effect: 'read' | 'act';
  readonly description: string;
  readonly run: (
    by: PersonViaModelActor,
    args: z.infer<(typeof EDITOR_TOOL_INPUTS)[N]>,
    viewer: Viewer,
  ) => Promise<unknown>;
}
export type EditorTools<N extends EditorToolName = EditorToolName> = {
  readonly [K in N]: EditorTool<K>;
};

let tools: Partial<EditorTools> = {};
export function registerEditorTools(impl: EditorTools): void {
  tools = impl;
}
export function editorTools(): Partial<EditorTools> {
  return tools;
}
export function resetEditorTools(): void {
  tools = {};
}
