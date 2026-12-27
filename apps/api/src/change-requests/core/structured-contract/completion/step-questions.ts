export interface StepSeat {
  readonly canAsk: boolean;
}

export interface StepReadyQuestion {
  ref: string;
  text: string;
  subject: string;
}
