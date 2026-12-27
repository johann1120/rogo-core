export interface ReviewSource {
  head: string;
  tree: string;
  pins: Readonly<Record<string, string>>;
}

export const EVIDENCE_STATES = [
  'observed',
  'unavailable',
  'interrupted',
  'stale',
  'timeout',
] as const;
export type EvidenceState = (typeof EVIDENCE_STATES)[number];

export interface ReviewEvidenceSummary {
  state: EvidenceState;
  deliveryId: string;
  source: ReviewSource | null;
  evidenceId: string | null;
  agentSessionId: string | null;
  experiments: number;
  summary: string;
}
