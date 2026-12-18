import { type PersonGrant as GrantRow, Prisma, type PrismaClient } from '@prisma/client';
import type { GrantPlace, Role } from '../../../../shared/core/domain/permission.js';
import {
  bootstrapPeople,
  type Identity,
  normalizeIdentity,
  type PeopleStore,
  PeopleStoreError,
  type Person,
  type PersonGrant,
  validateGrant,
  validateIdentity,
  validatePerson,
  validateSiteGrant,
} from '../../../core/ports/PeopleStore.port.js';

const personFields = {
  id: true,
  name: true,
  identities: { select: { provider: true, subject: true } },
} as const;

function grantOf({
  id,
  personId,
  role,
  clientId,
  customerId,
  productId,
  projectId,
}: GrantRow): PersonGrant {
  let place: GrantPlace = { kind: 'everything' };
  if (clientId !== null) place = { kind: 'client', id: clientId };
  if (customerId !== null) place = { kind: 'customer', id: customerId };
  if (productId !== null) place = { kind: 'product', id: productId };
  if (projectId !== null) place = { kind: 'project', id: projectId };
  validateGrant(role, place);
  return { id, personId, role, place };
}

function conflict(error: unknown, code: string) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

async function lockOperators(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('organization:operators',0))::text`;
}

export class PrismaPeopleStore implements PeopleStore {
  constructor(private readonly db: PrismaClient) {}

  async byIdentity(provider: string, subject: string): Promise<Person | null> {
    const identity = await this.db.personIdentity.findUnique({
      where: { provider_subject: normalizeIdentity({ provider, subject }) },
      select: { person: { select: personFields } },
    });
    return identity?.person ?? null;
  }

  byIds(personIds: readonly string[]): Promise<Person[]> {
    return this.db.person.findMany({
      where: { id: { in: [...new Set(personIds)] } },
      select: personFields,
    });
  }

  private async person(personId: string): Promise<Person> {
    const person = await this.db.person.findUnique({
      where: { id: personId },
      select: personFields,
    });
    if (!person) throw new PeopleStoreError('UNKNOWN_PERSON');
    return person;
  }

  async addIdentity(personId: string, identity: Identity): Promise<Person> {
    const data = { ...validateIdentity(identity), personId };
    try {
      await this.db.personIdentity.create({ data });
    } catch (error) {
      if (conflict(error, 'P2002')) throw new PeopleStoreError('DUPLICATE_IDENTITY');
      if (conflict(error, 'P2003')) throw new PeopleStoreError('UNKNOWN_PERSON');
      throw error;
    }
    return this.person(personId);
  }

  async replaceIdentity(personId: string, from: Identity, to: Identity): Promise<Person> {
    const next = validateIdentity(to);
    const person = await this.person(personId);
    try {
      const { count } = await this.db.personIdentity.updateMany({
        where: { ...normalizeIdentity(from), personId },
        data: next,
      });
      if (count === 0) throw new PeopleStoreError('UNKNOWN_IDENTITY');
    } catch (error) {
      if (conflict(error, 'P2002')) throw new PeopleStoreError('DUPLICATE_IDENTITY');
      throw error;
    }
    return this.person(person.id);
  }

  async create(raw: Omit<Person, 'id'>): Promise<Person> {
    const input = validatePerson(raw);
    try {
      return await this.db.person.create({
        data: { name: input.name, identities: { create: input.identities } },
        select: personFields,
      });
    } catch (error) {
      if (conflict(error, 'P2002')) throw new PeopleStoreError('DUPLICATE_IDENTITY');
      throw error;
    }
  }

  async grantsAt(
    places: readonly Exclude<GrantPlace, { kind: 'everything' }>[],
  ): Promise<PersonGrant[]> {
    const ids = (kind: GrantPlace['kind']) =>
      places.filter((place) => place.kind === kind).map((place) => place.id);
    const or = [
      ...(ids('client').length > 0 ? [{ clientId: { in: ids('client') } }] : []),
      ...(ids('customer').length > 0 ? [{ customerId: { in: ids('customer') } }] : []),
      ...(ids('product').length > 0 ? [{ productId: { in: ids('product') } }] : []),
      ...(ids('project').length > 0 ? [{ projectId: { in: ids('project') } }] : []),
    ];
    if (or.length === 0) return [];
    const rows = await this.db.personGrant.findMany({ where: { revokedAt: null, OR: or } });
    return rows.map((row) => grantOf(row));
  }

  async grantsFor(personId: string): Promise<PersonGrant[]> {
    const rows = await this.db.personGrant.findMany({ where: { personId, revokedAt: null } });
    return rows.map((row) => grantOf(row));
  }

  async give(personId: string, role: Role, place: GrantPlace): Promise<PersonGrant> {
    validateGrant(role, place);
    if (place.kind === 'project') {
      const [person] = await this.byIds([personId]);
      validateSiteGrant(person, place);
    }
    const data = {
      personId,
      role,
      clientId: place.kind === 'client' ? place.id : null,
      customerId: place.kind === 'customer' ? place.id : null,
      productId: place.kind === 'product' ? place.id : null,
      projectId: place.kind === 'project' ? place.id : null,
    };
    try {
      const row =
        role === 'super_admin'
          ? await this.db.$transaction(async (tx) => {
              await lockOperators(tx);
              return tx.personGrant.create({ data });
            })
          : await this.db.personGrant.create({ data });
      return grantOf(row);
    } catch (error) {
      if (conflict(error, 'P2002')) throw new PeopleStoreError('DUPLICATE_GRANT');
      if (conflict(error, 'P2003')) {
        const person = await this.db.person.findUnique({
          where: { id: personId },
          select: { id: true },
        });
        throw new PeopleStoreError(person === null ? 'UNKNOWN_PERSON' : 'INVALID_GRANT');
      }
      throw error;
    }
  }

  async remove(grantId: string): Promise<PersonGrant | null> {
    try {
      return grantOf(
        await this.db.personGrant.update({
          where: { id: grantId, revokedAt: null },
          data: { revokedAt: new Date() },
        }),
      );
    } catch (error) {
      if (conflict(error, 'P2025')) return null;
      throw error;
    }
  }

  async bootstrap(subjects: readonly string[]): Promise<void> {
    if (subjects.length === 0) return;
    await this.db.$transaction(async (tx) => {
      await lockOperators(tx);
      const existing = await tx.personGrant.findFirst({
        where: { role: 'super_admin' },
        select: { id: true },
      });
      if (existing) return;
      const granted = new Set<string>();
      for (const input of bootstrapPeople(subjects)) {
        const identity = await tx.personIdentity.findUnique({
          where: { provider_subject: { provider: 'auth0', subject: input.name } },
          select: { personId: true },
        });
        if (identity) {
          granted.add(identity.personId);
        } else {
          const person = await tx.person.create({
            data: { name: input.name, identities: { create: input.identities } },
            select: { id: true },
          });
          granted.add(person.id);
        }
      }
      await tx.personGrant.createMany({
        data: [...granted].map((personId) => ({ personId, role: 'super_admin' })),
      });
    });
  }
}
