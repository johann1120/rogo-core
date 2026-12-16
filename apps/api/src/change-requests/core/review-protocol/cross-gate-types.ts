// The shapes the review protocol's gate context carries across rounds and gates — a leaf module,
// importing nothing, so `adapter.ts` can name them without a cycle through the rules that build
// them (`escape-rule.ts`, verified-review-cycle 5.7; `settled-upstream.ts`, 7.1).

// What a round's findings can escape against (5.7).
export interface EscapeBasis {
  // The doer delivery the reviewer's last verdict judged (checkpoint N), and its round.
  judged: { recordId: string; round: number };
  // The delivery reviewed now (checkpoint N+1).
  reviewedRecordId: string;
  // Its parts that did not change since `judged`, nor did the code they cite.
  unchanged: readonly string[];
  // What this reviewer raised at the gate before this round — never new: `obligation <producer>
  // <id>` for an obligation it disputed or a blocking finding named, `part <part>` for a part a
  // blocking finding of it targeted on the delivery it reviewed then.
  raised: readonly string[];
}

// One item an earlier gate settled (7.1).
export interface SettledUpstreamItem {
  producer: string;
  obligationId: string;
  // The upstream gate (its step id) and its approving round.
  gateStepId: string;
  round: number;
  // The upstream review whose confirm it rests on.
  fromRecordId: string;
}
