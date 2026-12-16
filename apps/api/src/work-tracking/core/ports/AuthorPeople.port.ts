export interface AuthorPerson {
  id: string;
  name: string | null;
}

export interface AuthorPeople {
  find(subjects: readonly string[]): Promise<Map<string, AuthorPerson>>;
}

let impl: AuthorPeople | undefined;

export function registerAuthorPeople(port: AuthorPeople): void {
  impl = port;
}

export function getAuthorPeople(): AuthorPeople {
  if (!impl) throw new Error('AuthorPeople not wired');
  return impl;
}

export function resetAuthorPeople(): void {
  impl = undefined;
}
