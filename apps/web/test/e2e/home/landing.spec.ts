import { expect, test } from '@playwright/test';

test.describe('/', () => {
  test('authed nav links are visible from any authed page', async ({ page }) => {
    await page.goto('/org');
    await expect(page.getByRole('link', { name: 'Product', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Delivery', exact: true })).toBeVisible();
    // Org, Activities, Agents, Providers and Systems sit behind one Admin
    // link, as tabs under the header.
    await expect(page.getByRole('link', { name: 'Admin', exact: true })).toBeVisible();
    const tabs = page.getByRole('navigation', { name: 'Admin' });
    await expect(tabs.getByRole('link', { name: 'Org' })).toHaveAttribute('aria-current', 'page');
    await expect(tabs.getByRole('link', { name: 'Activities' })).toBeVisible();
    await expect(page.getByText('dev-bypass@local')).toBeVisible();
    await expect(page.getByText('AUTH_BYPASS')).toBeVisible();
  });
});
