// Native product work creation is the way a person begins a change request.
import { expect, test } from '@playwright/test';
import { apiGet } from '../../_helpers/api';
import {
  createAndOpenIntake,
  customerId,
  fillNewRequest,
  openNewRequest,
  pickCustomer,
  removeWorkItems,
} from '../../_helpers/newRequest';

const RUN = String(Date.now());
test.describe('Create work from Delivery', () => {
  test.afterAll(async () => {
    await removeWorkItems(RUN);
  });
  test('opens the full Request draft in its product, and Close leaves it', async ({ page }) => {
    const pane = await openNewRequest(page);
    await pane.getByRole('button', { name: /^Create request/ }).click();
    await expect(pane.getByText("Say what's needed.", { exact: true })).toBeVisible();
    await expect(pane.getByRole('radio', { name: 'Let intake decide' })).toBeChecked();
    await page
      .getByRole('dialog', { name: 'Create product work item' })
      .getByRole('button', { name: 'Close', exact: true })
      .first()
      .click();
    await expect(pane).toBeHidden();
    await expect(page).toHaveURL('/delivery');
  });
  test('the direct create address opens the reviewed work draft', async ({ page }) => {
    await page.goto('/delivery');
    await pickCustomer(page);
    await page.goto('/change-requests/new');
    await expect(page).toHaveURL('/change-requests/new');
    await expect(page.getByRole('dialog', { name: 'Create product work item' })).toBeVisible();
    await page
      .getByRole('dialog', { name: 'Create product work item' })
      .getByRole('button', { name: 'Close', exact: true })
      .first()
      .click();
    await expect(page.getByRole('dialog', { name: 'Create product work item' })).toBeHidden();
  });
  test('Create request files and links the Request, starts intake, and opens that intake', async ({
    page,
  }) => {
    const title = `Pause a change request from the list ${RUN}`,
      pane = await openNewRequest(page);
    await fillNewRequest(page, pane, `${title}\nPausing today means opening each one.`);
    await expect(pane.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(title);
    const number = await createAndOpenIntake(page, pane);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    const customer = await customerId();
    const { data: item } = await apiGet<{
      data: { kind: string; title: string; description: string; requestType: string | null };
    }>(`/api/work-items/by-number/${number}?customerId=${customer}`);
    expect(item).toMatchObject({
      kind: 'request',
      title,
      description: 'Pausing today means opening each one.',
      requestType: null,
    });
  });
  test('a typed feature Request keeps its type and has exactly one intake', async ({ page }) => {
    const title = `Export the audit log ${RUN}`,
      pane = await openNewRequest(page);
    await fillNewRequest(page, pane, title);
    await pane.getByRole('radio', { name: 'Feature', exact: true }).click();
    const number = await createAndOpenIntake(page, pane);
    const customer = await customerId();
    const { data: item } = await apiGet<{
      data: { id: string; status: string; requestType: string | null };
    }>(`/api/work-items/by-number/${number}?customerId=${customer}`);
    expect(item.requestType).toBe('feature');
    const intakes = await apiGet<{ data: unknown[] }>(
      `/api/cr-intake/intakes?customerId=${customer}&workItemId=${item.id}`,
    );
    expect(intakes.data).toHaveLength(1);
  });
});
