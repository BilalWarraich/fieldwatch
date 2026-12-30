import { expect, test, type Browser, type Page } from '@playwright/test';

const PASSWORD = 'fieldwatch-demo';
const SHOTS = process.env.SCREENSHOTS ? '../../docs/screenshots' : null;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}

async function newUser(browser: Browser, email: string) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await signIn(page, email);
  return { context, page };
}

test('sign-in page lists the demo accounts', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByText('Demo accounts')).toBeVisible();
  await shot(page, 'login');
});

test('an owner lands on the dashboard', async ({ page }) => {
  await signIn(page, 'sara@harborpoint.test');
  await expect(page.getByRole('heading', { name: /Good to see you, Sara/ })).toBeVisible();
  await expect(page.getByText('Open actions')).toBeVisible();
  await expect(page.getByTestId('live-status')).toContainText('Live');
  await shot(page, 'dashboard');
});

test('a new observation appears on a teammate’s board live, without a reload', async ({ browser }) => {
  const admin = await newUser(browser, 'omar@harborpoint.test');
  const inspector = await newUser(browser, 'lina@harborpoint.test');
  const title = 'Blocked fire exit at stair B';

  await admin.page.goto('/board');
  await expect(admin.page.getByTestId('column-open')).toBeVisible();

  await inspector.page.goto('/board');
  await inspector.page.getByRole('button', { name: 'New observation' }).click();
  const dialog = inspector.page.getByRole('dialog', { name: 'Report an observation' });
  await dialog.getByLabel('What did you see?').fill(title);
  await dialog.getByLabel('Details').fill('Pallets stacked against the push bar. Moved two; four remain.');
  await dialog.getByRole('combobox', { name: 'Severity', exact: true }).selectOption('critical');
  await dialog.getByRole('button', { name: 'Report observation' }).click();
  await expect(dialog).toBeHidden();

  // The admin's page never reloads: the card arrives over the WebSocket.
  await expect(admin.page.getByTestId('column-open').getByText(title).first()).toBeVisible();
  await expect(admin.page.getByRole('status').filter({ hasText: 'Lina Qureshi reported' })).toBeVisible();
  await shot(admin.page, 'board');

  await admin.context.close();
  await inspector.context.close();
});

test('the workflow moves an observation through to closed', async ({ browser }) => {
  const admin = await newUser(browser, 'omar@harborpoint.test');
  const { page } = admin;
  await page.goto('/board');
  await page.getByTestId('column-open').getByTestId('observation-card').first().getByRole('link').click();
  await expect(page.getByRole('button', { name: 'Start work' })).toBeVisible();
  await page.getByLabel('Assignee').selectOption({ label: 'Yusuf Rahman' });
  await page.getByRole('button', { name: 'Start work' }).click();
  await page.getByRole('button', { name: 'Mark resolved' }).click();
  await page.getByRole('button', { name: 'Verify and close' }).click();
  await expect(page.getByText('No workflow actions available to you.').or(page.getByRole('button', { name: 'Reopen' }))).toBeVisible();
  await expect(page.getByTestId('activity')).toContainText('Resolved → Closed');
  await page.getByLabel('Comment').fill('Checked on site walk. Signage replaced.');
  await page.getByRole('button', { name: 'Post update' }).click();
  await expect(page.getByTestId('activity')).toContainText('Signage replaced');
  await shot(page, 'observation');
  await admin.context.close();
});

test('viewers get a read-only experience', async ({ page }) => {
  await signIn(page, 'client@harborpoint.test');
  await page.goto('/board');
  await expect(page.getByTestId('column-open')).toBeVisible();
  await expect(page.getByRole('button', { name: 'New observation' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Audit log' })).toHaveCount(0);
});

test('switching organisation shows only that organisation’s data', async ({ page }) => {
  await signIn(page, 'sara@harborpoint.test');
  await page.goto('/sites');
  await expect(page.getByText('North Tower')).toBeVisible();
  await page.getByLabel('Organisation').selectOption({ label: 'Ridgeline Logistics' });
  await expect(page.getByText('Cross-dock Hub')).toBeVisible();
  await expect(page.getByText('North Tower')).toHaveCount(0);
  await expect(page.getByText('Your role: admin')).toBeVisible();
});

test('admins see the team and the audit trail', async ({ page }) => {
  await signIn(page, 'sara@harborpoint.test');
  await page.goto('/team');
  await expect(page.getByTestId('member-row')).toHaveCount(5);
  await shot(page, 'team');
  await page.goto('/audit');
  await expect(page.getByText('observation.created').first()).toBeVisible();
  await shot(page, 'audit');
});

test('the filtered list exports as CSV', async ({ page }) => {
  await signIn(page, 'omar@harborpoint.test');
  await page.goto('/observations');
  await page.getByLabel('Severity').selectOption('critical');
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
  expect(file.suggestedFilename()).toMatch(/^observations-\d{4}-\d{2}-\d{2}\.csv$/);
  const text = await (await file.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString('utf8'));
  const lines = text.trim().split('\r\n');
  expect(lines[0]).toContain('Ref,Title');
  expect(lines.length).toBeGreaterThan(1);
  expect(lines.slice(1).every((l) => l.includes(',critical,'))).toBe(true);
});

test('an assignee is notified live and can jump to the item', async ({ browser }) => {
  const admin = await newUser(browser, 'omar@harborpoint.test');
  const inspector = await newUser(browser, 'lina@harborpoint.test');
  await inspector.page.goto('/board');
  await inspector.page.getByRole('button', { name: /^Notifications/ }).click();
  const markAll = inspector.page.getByRole('button', { name: 'Mark all read' });
  if (await markAll.isVisible()) await markAll.click();
  await inspector.page.getByRole('button', { name: /^Notifications/ }).click();
  await expect(inspector.page.getByTestId('unread-count')).toHaveCount(0);

  await admin.page.goto('/board');
  await admin.page.getByRole('button', { name: 'New observation' }).click();
  const dialog = admin.page.getByRole('dialog', { name: 'Report an observation' });
  await dialog.getByLabel('What did you see?').fill('Trip hazard at loading bay');
  await dialog.getByRole('combobox', { name: 'Assign to' }).selectOption({ label: 'Lina Qureshi' });
  await dialog.getByRole('button', { name: 'Report observation' }).click();
  await expect(dialog).toBeHidden();

  await expect(inspector.page.getByTestId('unread-count')).toHaveText('1');
  await inspector.page.getByRole('button', { name: /^Notifications/ }).click();
  await inspector.page.getByTestId('notification').filter({ hasText: 'Trip hazard at loading bay' }).click();
  await expect(inspector.page.getByRole('heading', { name: 'Trip hazard at loading bay' })).toBeVisible();
  await expect(inspector.page.getByTestId('unread-count')).toHaveCount(0);

  await admin.context.close();
  await inspector.context.close();
});

test('forgot password confirms without revealing whether the account exists', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await page.getByLabel('Email').fill('nobody-here@harborpoint.test');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText('Check your inbox.')).toBeVisible();
  await expect(page.getByText(/If an account exists for that email/)).toBeVisible();
});
