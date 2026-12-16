import { actorFromId } from '../../../shared/core/domain/actor.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import type { AuthorPeople, AuthorPerson } from '../ports/AuthorPeople.port.js';
import type { RecordedAuthor, RecordedAuthors } from '../ports/RecordedAuthors.port.js';

const SYSTEM: RecordedAuthor = { id: 'system', name: 'Rogo', me: false };
const NOBODY: RecordedAuthor = { id: 'unknown', name: 'Unknown', me: false };

function subjectOf(recorded: string): string | null {
  const actor = actorFromId(recorded);
  return actor.kind === 'system' ? null : actor.sub;
}

function unknownAuthor(subject: string): RecordedAuthor {
  return { id: `unknown-${sha256(subject).slice(0, 16)}`, name: NOBODY.name, me: false };
}

export class RecordedAuthorResolver implements RecordedAuthors {
  constructor(private readonly people: () => AuthorPeople) {}

  async resolve(
    recorded: readonly (string | null)[],
    me: string | null,
  ): Promise<(recorded: string | null) => RecordedAuthor> {
    const subjects = new Map<string, string | null>();
    for (const entry of recorded) if (entry !== null) subjects.set(entry, subjectOf(entry));
    const wanted = [...new Set([...subjects.values()].filter((sub) => sub !== null))];
    const found =
      wanted.length > 0 ? await this.people().find(wanted) : new Map<string, AuthorPerson>();
    return (entry) => {
      if (entry === null) return NOBODY;
      const subject = subjects.get(entry) ?? subjectOf(entry);
      if (subject === null) return SYSTEM;
      const person = found.get(subject);
      if (!person) return unknownAuthor(subject);
      return { id: person.id, name: person.name ?? NOBODY.name, me: person.id === me };
    };
  }
}
