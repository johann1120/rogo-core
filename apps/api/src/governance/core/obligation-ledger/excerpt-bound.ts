// The most an obligation's excerpt may be, in characters (developer-loop-speed-and-judge-
// convergence 3.1): the ONE bound. The judge check builds every excerpt within it — all of an
// answer's citations together (the citation reader's `joinedExcerptOf`) — and the judge's prompt
// states it and cuts nothing built within it (`obligation-judge-prompt.ts`). A plain value beside
// the ledger, not on the judge's port: the contract engine may not import a port's values.
export const OBLIGATION_EXCERPT_MAX_CHARS = 6000;
