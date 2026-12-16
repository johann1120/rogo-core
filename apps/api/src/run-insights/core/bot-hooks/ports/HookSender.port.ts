// The one POST of a delivery (_plans/cr-retro/improvement-bot.md, 2.4): the dispatcher signs, the
// sender only carries. Throws on a network error or a timeout; any status is an answer.

export interface HookRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

export interface HookAnswer {
  status: number;
  // A refusal's body (a status outside 2xx), read up to a bound: what the bot said, for the
  // failure's line (run-logging 12.2). A 2xx answer's body is not read.
  body?: string;
}

export interface HookSender {
  send(request: HookRequest): Promise<HookAnswer>;
}
