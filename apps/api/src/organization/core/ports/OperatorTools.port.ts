import type { ToolCaller } from '../../../shared/core/domain/actor.js';

export const OPERATOR_TOOL_NAMES = [
  'org_list',
  'client_create',
  'customer_create',
  'product_create',
  'site_list',
  'site_register',
  'site_remove',
  'site_people',
  'site_person_invite',
  'site_person_remove',
  'site_person_email',
  'ticket_board_connect',
  'ticket_board_show',
  'ticket_board_discover',
  'ticket_board_map',
  'ticket_board_preview',
  'ticket_board_run',
] as const;
export type OperatorToolName = (typeof OPERATOR_TOOL_NAMES)[number];

export interface OperatorTool {
  description: string;
  run: (caller: ToolCaller, args: never) => Promise<unknown>;
}
export type OperatorTools = Record<OperatorToolName, OperatorTool>;

let tools: OperatorTools | undefined;
export function registerOperatorTools(impl: OperatorTools) {
  tools = impl;
}
export function operatorTools(): Partial<OperatorTools> {
  return tools ?? {};
}
export function resetOperatorTools() {
  tools = undefined;
}
