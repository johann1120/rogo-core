// Durable sweeper checkpoints and cutoffs. Values retain their original textual encoding;
// each owning adapter interprets its own value (a timestamp, set-version cursor, ...).
export interface ISweepCursors {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}
