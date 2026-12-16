/* eslint-disable sonarjs/no-clear-text-protocols -- Fixtures exercise the isolated HTTP stack's secure-context boundary. */
import { describe, expect, it } from 'vitest';

import { managedBrowserOptions } from './managed-browser-origin';

const origin = 'http://host.docker.internal:28000';
const managed = {
  ROGO_E2E_MANAGED: '1',
  ROGO_E2E_RUN_ID: '900ddfab-e5a0-412e-8d7a-13120e176724',
  ROGO_E2E_PROJECT: 'rogo-v-900ddfabe5a0412e8d7a13120e176724',
  ROGO_E2E_PORT_BASE: '28000',
  ROGO_E2E_CLIENT_HOST: 'host.docker.internal',
};

describe('managed Chromium secure origin', () => {
  it('grants only the selected owned origin', () => {
    expect(managedBrowserOptions(origin, managed)).toEqual({
      channel: 'chromium',
      launchOptions: { args: [`--unsafely-treat-insecure-origin-as-secure=${origin}`] },
    });
  });

  it('leaves ordinary browser runs unchanged', () => {
    expect(managedBrowserOptions(origin, {})).toEqual({});
    expect(managedBrowserOptions(origin, { ...managed, ROGO_E2E_MANAGED: '0' })).toEqual({});
  });

  it('needs no exception for the managed localhost origin', () => {
    expect(
      managedBrowserOptions('http://localhost:28000', {
        ...managed,
        ROGO_E2E_CLIENT_HOST: 'localhost',
      }),
    ).toEqual({});
  });

  it.each([
    'http://host.docker.internal:28001',
    'http://other.example:28000',
    'http://host.docker.internal:28000/path',
    'http://host.docker.internal:28000,http://other.example',
    'http://user@host.docker.internal:28000',
    'https://host.docker.internal:28000',
  ])('refuses an origin override: %s', (url) => {
    expect(() => managedBrowserOptions(url, managed)).toThrow('Managed browser origin must match');
  });

  it.each([
    { ROGO_E2E_PROJECT: 'rogo-local' },
    { ROGO_E2E_RUN_ID: '' },
    { ROGO_E2E_PORT_BASE: '08000' },
    { ROGO_E2E_PORT_BASE: '65505' },
    { ROGO_E2E_CLIENT_HOST: 'other.example' },
  ])('refuses invalid ownership or port metadata: %j', (override) => {
    expect(() => managedBrowserOptions(origin, { ...managed, ...override })).toThrow(
      'Managed browser origin must match',
    );
  });
});
