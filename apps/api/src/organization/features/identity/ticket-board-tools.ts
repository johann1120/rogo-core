import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import {
  getTicketBoardAdmin,
  TicketBoardRefusedError,
} from '../../../product/core/ports/TicketBoardAdmin.port.js';
import { getTicketBoardControls } from '../../../product/core/ports/TicketBoardControls.port.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';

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

export const TICKET_BOARD_TOOLS = {
  ticket_board_connect: {
    effect: 'act',
    description:
      'Connect existing Monday boards by column IDs and label mappings. Supply the System and a token on first connect. Set the module map before triage.',
    run: (_by, args) => boardAdmin(getTicketBoardAdmin().connect(args)),
  },
  ticket_board_show: {
    effect: 'read',
    description:
      "A customer's ticket board connections (`customerId`): boards, column ids, module map, the System, `triageFrom`, whether it is enabled, whether it has a token, and the tickets triage failed on (attempts, last failure, when it gave up, whether the failed label was written). Never the token.",
    run: (_by, args) => boardAdmin(getTicketBoardAdmin().show(args)),
  },
  ticket_board_discover: {
    effect: 'read',
    description:
      'Read Monday columns, labels, users, modules and parent items using a connection ID or token and board IDs.',
    run: (_by, args) => boardAdmin(getTicketBoardAdmin().discover(args)),
  },
  ticket_board_preview: {
    effect: 'read',
    description:
      'Preview one Monday ticket by connection ID and ticket ID. Returns a stored preview ID and planned writes without changing Monday.',
    run: (_by, args) => boardAdmin(getTicketBoardControls().of(args.connectionId, args.ticketId)),
  },
  ticket_board_run: {
    effect: 'act',
    description:
      'Write to Monday for one connection using exactly one stored preview ID or work item ID. Can run while automatic triage is off.',
    run: (_by, args) => boardAdmin(getTicketBoardControls().run(args)),
  },
  ticket_board_map: {
    effect: 'act',
    description:
      'Replace the module owners, projects, repositories, parent items and catch-all for a connected board pair.',
    run: (_by, args) => boardAdmin(getTicketBoardAdmin().map({ ...args })),
  },
} satisfies Partial<EditorTools>;
