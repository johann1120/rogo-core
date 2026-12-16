import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { pageAccessToken } from '@/organization/lib/pageAccessToken';
import { BrowserApiProvider } from '@/shared/lib/browserApi';
import CrPage from '../../../../app/(authed)/(change-requests)/change-requests/[id]/page';
import CrWindowPage from '../../../../app/(window)/windows/change-requests/[id]/page';
import CrWindowLayout from '../../../../app/(window)/windows/change-requests/layout';
import { ChangeRequestPageContent } from './ChangeRequestPageContent';

vi.mock('./ChangeRequestPageContent', () => ({ ChangeRequestPageContent: () => null }));
vi.mock('@/env', () => ({ env: { apiUrl: 'https://api.test' } }));
vi.mock('@/organization/lib/pageAccessToken', () => ({
  pageAccessToken: vi.fn(() => Promise.resolve('window-token')),
}));
describe('the separate CR window route', () => {
  it('renders the same extracted CR content as the full CR page', () => {
    expect(CrWindowPage).toBe(ChangeRequestPageContent);
    expect(CrPage).toBe(ChangeRequestPageContent);
  });
  it('mints its own browser API token around a chrome-less viewport', async () => {
    const result = await CrWindowLayout({ children: <span>CR content</span> });
    expect(pageAccessToken).toHaveBeenCalled();
    expect(result.type).toBe(BrowserApiProvider);
    expect(result.props).toMatchObject({ apiUrl: 'https://api.test', accessToken: 'window-token' });
    const content = result.props.children as ReactElement<{ className: string }>;
    expect(content.type).toBe('main');
    expect(content.props.className).toContain('h-dvh');
  });
});
