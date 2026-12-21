import type {
  TicketBoardConnectInput,
  TicketBoardDiscoverInput,
  TicketBoardMapInput,
  TicketBoardPreviewInput,
  TicketBoardRunInput,
  TicketBoardShowInput,
} from '@rogo/api-schemas';

import {
  getTicketBoardAdmin,
  TicketBoardRefusedError,
} from '../../../product/core/ports/TicketBoardAdmin.port.js';
import { getTicketBoardControls } from '../../../product/core/ports/TicketBoardControls.port.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import type { OperatorTools } from '../../core/ports/OperatorTools.port.js';

const STATUS: Record<TicketBoardRefusedError['code'], number> = {
  PREVIEW_STALE: 409,
  CONNECTION_DISABLED: 409,
  PASS_BUSY: 409,
  TICKET_NOT_ON_BOARD: 400,
  NOTHING_TO_DO: 409,
  TRIAGE_FAILED: 502,
  NOT_FOUND: 404,
  NO_SECRET_KEY: 409,
  NO_TOKEN: 400,
  BOARD_NOT_FOUND: 400,
  INVALID_LINK: 400,
  LABEL_NOT_FOUND: 400,
  ITEM_NOT_FOUND: 400,
  OWNER_NOT_FOUND: 400,
  INVALID_MAP: 400,
  GROUP_NOT_FOUND: 400,
  COLUMN_NOT_FOUND: 400,
  OUTSIDE_CUSTOMER: 400,
  BOARD_UNAVAILABLE: 502,
};

async function boardAdmin<T>(change: Promise<T>): Promise<T> {
  try {
    return await change;
  } catch (error) {
    if (error instanceof TicketBoardRefusedError)
      throw new HttpError(STATUS[error.code], error.code, error.message, undefined, {
        retriable: error.code === 'BOARD_UNAVAILABLE' || error.code === 'PASS_BUSY',
      });
    throw error;
  }
}

export const TICKET_BOARD_TOOLS: Pick<
  OperatorTools,
  | 'ticket_board_connect'
  | 'ticket_board_show'
  | 'ticket_board_map'
  | 'ticket_board_discover'
  | 'ticket_board_preview'
  | 'ticket_board_run'
> = {
  ticket_board_connect: {
    description:
      'Connect existing Monday boards by column IDs and label mappings. Supply the System and a token on first connect. Set the module map before triage.',
    run: (_caller: ToolCaller, args: TicketBoardConnectInput) =>
      boardAdmin(getTicketBoardAdmin().connect(args)),
  },
  ticket_board_show: {
    description:
      "A customer's ticket board connections (`customerId`): boards, column ids, module map, the System, `triageFrom`, whether it is enabled, whether it has a token, and the tickets triage failed on (attempts, last failure, when it gave up, whether the failed label was written). Never the token.",
    run: (_caller: ToolCaller, args: TicketBoardShowInput) =>
      boardAdmin(getTicketBoardAdmin().show(args)),
  },
  ticket_board_discover: {
    description:
      'Read Monday columns, labels, users, modules and parent items using a connection ID or token and board IDs.',
    run: (_caller: ToolCaller, args: TicketBoardDiscoverInput) =>
      boardAdmin(getTicketBoardAdmin().discover(args)),
  },
  ticket_board_preview: {
    description:
      'Preview one Monday ticket by connection ID and ticket ID. Returns a stored preview ID and planned writes without changing Monday.',
    run: (_caller: ToolCaller, args: TicketBoardPreviewInput) =>
      boardAdmin(getTicketBoardControls().of(args.connectionId, args.ticketId)),
  },
  ticket_board_run: {
    description:
      'Write to Monday for one connection using exactly one stored preview ID or work item ID. Can run while automatic triage is off.',
    run: (_caller: ToolCaller, args: TicketBoardRunInput) =>
      boardAdmin(getTicketBoardControls().run(args)),
  },
  ticket_board_map: {
    description:
      'Replace the module owners, projects, repositories, parent items and catch-all for a connected board pair.',
    run: (_caller: ToolCaller, args: TicketBoardMapInput) =>
      boardAdmin(getTicketBoardAdmin().map({ ...args })),
  },
};
