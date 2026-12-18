import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { SitePeopleError } from '../../core/identity/site-people.js';
import { AccessAllowListError } from '../../core/ports/AccessAllowList.port.js';
import { OrgWriteError } from '../../core/ports/OrgWrites.port.js';
import { PeopleStoreError } from '../../core/ports/PeopleStore.port.js';
import { SiteStoreError } from '../../core/ports/SiteStore.port.js';

function allowListRefusal(error: AccessAllowListError): HttpError {
  if (error.code === 'UNAVAILABLE')
    return new HttpError(
      503,
      'ALLOW_LIST_UNAVAILABLE',
      'The allow-list did not answer.',
      undefined,
      {
        retriable: true,
        cause: error,
      },
    );
  return new HttpError(502, 'ALLOW_LIST_REFUSED', 'The allow-list refused the change.', undefined, {
    cause: error,
  });
}

function sitePeopleRefusal(error: SitePeopleError): HttpError {
  if (error.code === 'NOT_FOUND') return new HttpError(404, 'NOT_FOUND', 'Not found.');
  if (error.code === 'EMAIL_TAKEN')
    return new HttpError(409, error.code, 'Another person has that email.');
  return new HttpError(400, error.code, 'Invalid person or place.');
}

function siteStoreRefusal(error: SiteStoreError): HttpError {
  if (error.code === 'UNKNOWN_CUSTOMER') return new HttpError(404, 'NOT_FOUND', 'Not found.');
  if (error.code === 'DUPLICATE_SITE') return new HttpError(409, error.code, 'Already registered.');
  return new HttpError(400, error.code, 'Invalid site.');
}

export function siteAdminRefusal(error: unknown): unknown {
  if (error instanceof AccessAllowListError) return allowListRefusal(error);
  if (error instanceof SitePeopleError) return sitePeopleRefusal(error);
  if (error instanceof SiteStoreError) return siteStoreRefusal(error);
  if (error instanceof PeopleStoreError)
    return new HttpError(400, error.code, 'Invalid person or grant.');
  if (error instanceof OrgWriteError)
    return new HttpError(error.code === 'NOT_FOUND' ? 404 : 409, error.code, error.message);
  return error;
}

export async function siteAdmin<T>(change: Promise<T>): Promise<T> {
  try {
    return await change;
  } catch (error) {
    throw siteAdminRefusal(error);
  }
}
