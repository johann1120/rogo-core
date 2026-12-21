export interface CancelTarget {
  id: string;
  updatedAt: string;
}

export interface RequestCancellation {
  check(
    customerId: string,
    target: CancelTarget,
    resuming: boolean,
    endedDelivery?: boolean,
  ): Promise<boolean>;
  cancel(customerId: string, target: CancelTarget): Promise<void>;
}
