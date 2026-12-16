export interface RunAuditTrends {
  source: 'sealed_audited_runs';
  refusals: {
    checkId: string;
    code: string;
    activityType: string;
    refusals: number;
    changeRequests: number;
  }[];
  parks: { kind: string; cause: string; parks: number; changeRequests: number }[];
  costs: {
    activityType: string;
    costUsd: number;
    chargedUsd: number;
    estimatedUsd: number;
    changeRequests: number;
  }[];
}
export const emptyAuditTrends = (): RunAuditTrends => ({
  source: 'sealed_audited_runs',
  refusals: [],
  parks: [],
  costs: [],
});
