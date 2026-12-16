export type CustomerReleaseAnswer =
  | { state: 'released'; at: string }
  | { state: 'not_released' }
  | { state: 'unavailable' };

export interface CustomerReleaseAnswers {
  releasedOf(changeRequestIds: readonly string[]): Promise<Map<string, CustomerReleaseAnswer>>;
}

export function allReleased(answers: readonly CustomerReleaseAnswer[]): CustomerReleaseAnswer {
  if (answers.length === 0 || answers.some((answer) => answer.state === 'not_released'))
    return { state: 'not_released' };
  if (answers.some((answer) => answer.state === 'unavailable')) return { state: 'unavailable' };
  const times = answers.flatMap((answer) => (answer.state === 'released' ? [answer.at] : []));
  return { state: 'released', at: times.toSorted((a, b) => a.localeCompare(b)).at(-1) ?? '' };
}

let implementation: CustomerReleaseAnswers | undefined;

export function registerCustomerReleaseAnswers(port: CustomerReleaseAnswers): void {
  implementation = port;
}

export function getCustomerReleaseAnswers(): CustomerReleaseAnswers {
  if (!implementation) throw new Error('CustomerReleaseAnswers not wired');
  return implementation;
}

export function resetCustomerReleaseAnswers(): void {
  implementation = undefined;
}
