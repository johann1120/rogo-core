// Structural execution references shared by workflow, hosts and protocol adapters.
// Keep this leaf free of runtime decoders, registries and contract imports.
export interface CorrectionDelivery {
  readonly stepKey: string;
  readonly activityType: string;
  readonly recordId: string;
  readonly payloadDigest: string;
  readonly ledgerDigest: string | null;
}

export interface DesignCorrectionExecution {
  readonly operationKey: string;
  readonly base: CorrectionDelivery;
}
