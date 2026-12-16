// Change request intake, end to end on the Null agent (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4f, "E2e smoke"):
//   1. New request: text and project, Start intake
//   2. the intake opens; the Null analyst submits one change request
//   3. Create CR and start design
//   4. the Request shows its intake (approved) and its change request; it is In Progress
//   5. deleting the Request is refused; Cancel instead is offered
// The page is kept current by push, not by a poll (_plans/mvp-rework/03-move-chats-onto-base.md,
// 1.4): the headless run's submission reaches it through `conversation.changed` on the intake's
// room with no reload, and a headless intake still has no composer. That no interval re-reads the
// record with no live run is `features/cr-intake/useIntake.spec.ts` ("does not poll, in either
// mode, with no live run"); a live run is read on an interval (`intake-run-recovery.spec.ts`).
// Driven by role and label, as a person would. The run's work items carry its
// stamp and are removed when it is done.

import { expect, test } from '@playwright/test';

import {
  createAndOpenIntake,
  fillNewRequest,
  openNewRequest,
  removeWorkItems,
} from '../../_helpers/newRequest';

import { documentOverflow, fittedPage, fittedRegion } from '../../_helpers/pageHeight';

const RUN = String(Date.now());

test.describe('/work-items — change request intake', () => {
  test.afterAll(async () => {
    await removeWorkItems(RUN);
  });

  test('New request → intake → Create CR → the Request shows both', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    // 1. New request.
    const title = `Show the VAT number on invoices ${RUN}`;
    const form = await openNewRequest(page);
    await fillNewRequest(page, form, `${title}\n\nEvery invoice shows the customer's VAT number.`);
    await createAndOpenIntake(page, form);

    // 2. The intake opens; headless on the Null agent, it submits one CR, and the push brings it
    // to the page with no reload.
    await page.waitForURL(/\/work-items\/RQ-\d+\/intake\/1$/, { timeout: 30_000 });
    const ref = new URL(page.url()).pathname.split('/')[2] ?? '';
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    const create = page.getByRole('button', { name: /^Create CR on .+ and start design/ });
    await expect(create).toBeEnabled({ timeout: 90_000 });
    await expect(page.getByRole('region', { name: 'Proposal' })).toContainText('Submitted');
    // Headless: no composer.
    await expect(page.getByTestId('composer')).toHaveCount(0);

    await expect(fittedPage(page)).toBeVisible();
    await expect(fittedRegion(page)).toHaveCount(1);
    expect(await documentOverflow(page)).toBeLessThanOrEqual(1);

    // 3. Create it: the footer says where it went.
    await create.click();
    await expect(page.getByText(/^Created CR-\d+\./)).toBeVisible({ timeout: 30_000 });
    const open = page.getByRole('link', { name: /^Open CR-\d+/ });
    await expect(open).toBeVisible();
    const crNumber = (await open.textContent())?.replace('Open ', '') ?? '';

    // 4. Back on the Request: its intake approved, its CR, In Progress.
    await page.getByRole('link', { name: `Back to ${ref}` }).click();
    await page.waitForURL((url) => url.searchParams.get('item') === ref);
    const pane = page.getByRole('region', { name: `${ref} ${title}` });
    await expect(pane).toBeVisible();
    await expect(pane.getByRole('link', { name: /Intake 1/ })).toContainText('Approved');
    await expect(pane.getByText(crNumber, { exact: true }).first()).toBeVisible();
    await expect(pane).toContainText('In Progress');

    // 5. Delete is refused while it has change requests; Cancel is offered.
    await pane.getByRole('button', { name: 'More actions' }).first().click();
    await page.getByRole('menuitem', { name: /^Delete request/ }).click();
    const refusal = page.getByRole('alertdialog', { name: `${ref} cannot be deleted` });
    await expect(refusal).toBeVisible();
    await expect(refusal.getByRole('button', { name: 'Cancel it instead' })).toBeVisible();
  });
});
