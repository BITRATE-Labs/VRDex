import { expect, test } from '@playwright/test';

test('draft row actions confirm discard without affecting other events @flow @fixture', async ({ page }, info) => {
  await page.goto('/playwright/event-inventory');
  const drafts = page.getByRole('listitem').filter({ hasText: 'Harbor sessions' });
  await expect(drafts).toHaveCount(2);
  await drafts.first().getByLabel('More actions for Harbor sessions').click();
  await expect(drafts.first().getByRole('button', { name: 'Discard draft' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('draft-actions.png') });
  await drafts.first().getByRole('button', { name: 'Discard draft' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Discard draft?' });
  await confirmation.getByRole('button', { name: 'Keep draft' }).click();
  await expect(drafts).toHaveCount(2);
  await drafts.first().getByLabel('More actions for Harbor sessions').click();
  await drafts.first().getByRole('button', { name: 'Discard draft' }).click();
  await confirmation.getByRole('button', { name: 'Discard draft' }).click();
  await expect(drafts).toHaveCount(1);
  await expect(page.getByRole('listitem').filter({ hasText: 'Date only night' })).toBeVisible();
});

test('discard shows the active broadcast error and keeps the draft @flow @fixture', async ({ page }) => {
  await page.goto('/playwright/event-inventory?session=discard-locked');
  const draft = page.getByRole('listitem').filter({ hasText: 'Harbor sessions' }).last();
  await draft.getByLabel('More actions for Harbor sessions').click();
  await draft.getByRole('button', { name: 'Discard draft' }).click();
  const dialog = page.getByRole('dialog', { name: 'Discard draft?' });
  await dialog.getByRole('button', { name: 'Discard draft' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Stop the active broadcast first.');
  await dialog.getByRole('button', { name: 'Keep draft' }).click();
  await expect(draft).toBeVisible();
});

test('Account Admin mode can be turned off from the header @flow @fixture', async ({ page }, info) => {
  await page.goto('/playwright/event-inventory');
  await expect(page.getByRole('heading', { name: 'My events', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Turn on Admin mode' })).toHaveCount(0);
  await page.goto('/playwright/event-inventory?session=admin-mode');
  await page.getByRole('button', { name: 'Turn on Admin mode' }).press('Enter');
  const exit = page.locator('header').getByRole('button', { name: 'Turn off Admin mode' });
  await expect(exit).toBeVisible();
  await page.screenshot({ path: info.outputPath('admin-mode.png') });
  await exit.press('Enter');
  await expect(page.getByRole('button', { name: 'Turn on Admin mode' })).toBeVisible();
  await expect(exit).toHaveCount(0);
});

test('opens owned and staffed club workspaces from My clubs @flow @fixture', async ({ page, isMobile }, info) => {
  await page.goto('/playwright/event-inventory?session=clubs');
  const nav = page.getByTestId('inventory-navigation');
  if (isMobile) await nav.getByRole('button', { name: 'Menu', exact: true }).click();
  const entry = nav.getByRole('link', { name: 'My clubs', exact: true });
  await expect(entry).toBeVisible();
  await expect(entry).toHaveAttribute('href', '/account/communities');
  if (isMobile) await page.keyboard.press('Escape');

  const directory = page.getByRole('list', { name: 'My clubs' });
  await expect(directory.getByRole('listitem')).toHaveCount(2);
  await expect(directory.getByRole('link', { name: 'Afterglow Owner' })).toHaveAttribute('href', '/account/communities/afterglow');
  const staffed = directory.getByRole('link', { name: 'Night Market Staff' });
  await expect(staffed).toHaveAttribute('href', '/account/communities/night-market');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('my-clubs.png'), fullPage: true });

  await staffed.click();
  await expect(page).toHaveURL(
    url => url.pathname === '/sign-in' && url.searchParams.get('returnTo') === '/account/communities/night-market',
    { timeout: 15_000 },
  );

  await page.goto('/playwright/event-inventory?session=clubs&contributor=1');
  await expect(page.getByText('No clubs', { exact: true })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('inventory-sign-out')));
  await expect(directory).toHaveCount(0);
  await expect(entry).toHaveCount(0);
});

test('preserves authenticated navigation, search focus and mobile width @flow @fixture', async ({ page, isMobile }, testInfo) => {
  test.setTimeout(60000);
  await page.route(/\/search\/suggest\?q=aurora$/, (route) => route.fulfill({
    json: { results: [{ entityType: 'profile', profileType: 'person', slug: 'aurora', title: 'Aurora', routePath: '/aurora' }] },
  }));
  await page.goto('/playwright/event-inventory?session=navigation');
  const nav = page.getByTestId('inventory-navigation');
  const menu = nav.getByRole('button', { name: 'Menu', exact: true });
  if (isMobile) await menu.click();
  await expect(nav.getByRole('link', { name: 'My events', exact: true })).toBeVisible();
  if (isMobile) await page.keyboard.press('Escape');
  await expect(page.getByRole('link', { name: 'Add event', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Event reports', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add event for Afterglow', exact: true })).toBeVisible();
  const search = nav.getByRole('button', { name: 'Search', exact: true });
  await search.click();
  const input = nav.getByRole('combobox', { name: 'Search VRDex' });
  await expect(input).toBeFocused();
  await input.fill('aurora');
  await expect(nav.getByRole('option')).toHaveCount(1);
  await input.press('ArrowDown');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await expect(page).toHaveURL(/playwright\/event-inventory\?session=navigation$/);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await input.press('Escape');
  await expect(search).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath('my-events.png'), fullPage: true });
});

test.describe('My events @fixture', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/playwright/event-inventory');
    await expect(page.getByRole('heading', { name: 'My events', exact: true })).toBeVisible({ timeout: 5000 });
  });

  test('filters all work and searches titles and community names with keyboard controls', async ({ page }) => {
    await expect(page.getByRole('button', { name: 'Recent & upcoming', pressed: true })).toBeVisible();
    await expect(page.getByRole('listitem')).toHaveCount(3);
    await expect(page.getByText('Past session', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Drafts', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('listitem')).toHaveCount(2);
    await expect(page.getByRole('heading', { name: 'Afterglow', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Personal drafts', exact: true })).toBeVisible();
    await expect(page.getByText('Retracted', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Upcoming', exact: true }).click();
    await expect(page.getByRole('listitem')).toHaveCount(1);
    await expect(page.getByText('Date only night')).toBeVisible();
    await expect(page.getByText(/Time TBA/)).toBeVisible();
    await page.getByRole('button', { name: 'Past', exact: true }).click();
    await expect(page.getByText('Past session')).toBeVisible();
    await page.getByRole('button', { name: 'All', exact: true }).click();
    await page.getByLabel('Find an event', { exact: true }).fill('   harbor   ');
    await expect(page.getByRole('listitem')).toHaveCount(2);
    await page.getByLabel('Find an event', { exact: true }).fill('Afterglow');
    await expect(page.getByRole('listitem')).toHaveCount(4);
  });

  test('keeps distinct equal titles and grants only authorized continuation routes', async ({ page }) => {
    await page.getByRole('button', { name: 'All', exact: true }).click();
    const rows = page.getByRole('listitem');
    const same = rows.filter({ hasText: 'Harbor sessions' });
    await expect(same).toHaveCount(2);
    await expect(same.nth(0).getByRole('link', { name: 'Continue', exact: true })).toHaveAttribute('href', '/events/new?draft=intake-1');
    await expect(same.nth(1).getByRole('link', { name: 'Continue', exact: true })).toHaveAttribute('href', '/afterglow/events/harbor/edit');
    await expect(same.nth(0).getByText(/Expires/)).toBeVisible();
    const publishedStaff = rows.filter({ hasText: 'Date only night' });
    await expect(publishedStaff.getByRole('link', { name: 'Edit', exact: true })).toHaveAttribute('href', '/afterglow/events/date-only/edit');
    await expect(publishedStaff.getByRole('link', { name: 'Continue', exact: true })).toHaveCount(0);
    const retracted = rows.filter({ hasText: 'Retracted night' });
    await expect(retracted.getByText('Retracted', { exact: true })).toBeVisible();
    await expect(retracted.getByRole('link')).toHaveCount(0);
    await expect(rows.filter({ hasText: 'Unavailable night' }).getByText('Unavailable', { exact: true })).toBeVisible();
    await expect(page.getByText('Expired intake')).toHaveCount(0);
    await expect(page.getByText(/Discord/)).toHaveCount(0);
    const link = same.nth(0).getByRole('link', { name: 'Continue', exact: true });
    await link.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/sign-in\?returnTo=/);
    expect(new URL(page.url()).searchParams.get('returnTo')).toBe('/events/new?draft=intake-1');
    await page.goto('/playwright/event-inventory');
    await page.getByRole('listitem').filter({ hasText: 'Harbor sessions' }).nth(1).getByRole('link', { name: 'Continue', exact: true }).click();
    await expect(page).toHaveURL(/sign-in\?returnTo=/);
    expect(new URL(page.url()).searchParams.get('returnTo')).toBe('/afterglow/events/harbor/edit');
  });

  test('follows empty pages automatically until there is a match', async ({ page }) => {
    await page.getByLabel('Find an event', { exact: true }).fill('later');
    await expect(page.getByText('Later match')).toBeVisible();
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('inventory-later-reads')))).toBe(5);
    await expect(page.getByRole('button', { name: 'Load more', exact: true })).toHaveCount(0);
    await page.getByLabel('Find an event', { exact: true }).fill('absent');
    await expect(page.getByText('No events', { exact: true })).toBeVisible();
  });

  test('loads the next page after a short page without a button press', async ({ page }) => {
    await page.getByLabel('Find an event', { exact: true }).fill('short');
    await expect(page.getByText('First draft 4', { exact: true })).toBeVisible();
    await page.getByText('First draft 4', { exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByText('Next draft', { exact: true })).toBeVisible();
    await expect(page.getByRole('listitem')).toHaveCount(5);
  });

  test('discards a query changed while loading and fails a source visibly with retry', async ({ page }) => {
    const input = page.getByLabel('Find an event', { exact: true });
    await input.fill('slow');
    await expect(page.getByText('Loading events…', { exact: true })).toBeVisible();
    await input.fill('harbor');
    await expect(page.getByRole('listitem')).toHaveCount(2);
    await page.evaluate(() => window.dispatchEvent(new Event('inventory-release')));
    await expect(page.getByText('Slow stale match')).toHaveCount(0);
    await input.fill('failure');
    await expect(page.getByRole('alert').filter({ hasText: 'Unable to load this page.' })).toBeVisible();
    await expect(page.getByRole('listitem')).toHaveCount(0);
    await expect(page.getByText('No events', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByText('Recovered match')).toBeVisible();
  });


});

test('contributor-only inventory loads all filters with an empty search @fixture', async ({ page }) => {
  await page.goto('/playwright/event-inventory?contributor=1');
  await expect(page.getByRole('heading', { name: 'My events', exact: true })).toBeVisible({ timeout: 5000 });
  await expect(page.getByRole('link', { name: 'Add event for Afterglow', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Add event', exact: true })).toBeVisible();
  for (const [filter, count] of [['Drafts', 1], ['Upcoming', 0], ['Past', 1], ['All', 3]] as const) {
    await page.getByRole('button', { name: filter, exact: true }).click();
    await expect(page.getByLabel('Find an event', { exact: true })).toHaveValue('');
    await expect(page.getByRole('listitem')).toHaveCount(count);
    await expect(page.getByText('Loading events…', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Load more', exact: true })).toHaveCount(0);
  }
});


test('removes inventory rows on sign-out and keeps auth-loading queries skipped @fixture', async ({ page }) => {
  await page.goto('/playwright/event-inventory');
  await expect(page.getByRole('listitem')).toHaveCount(3);
  await page.evaluate(() => window.dispatchEvent(new Event('inventory-sign-out')));
  await expect(page.getByRole('listitem')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'My events', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Sign in', exact: true }).first()).toBeVisible();
  await page.goto('/playwright/event-inventory?session=loading');
  await expect(page.getByRole('heading', { name: 'My events', exact: true })).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem('inventory-protected-reads'))).toBe('0');
});


test('metadata source failure clears the inventory and retries the whole traversal @fixture', async ({ page }) => {
  await page.goto('/playwright/event-inventory?session=shortcuts-failure');
  await expect(page.getByRole('alert').filter({ hasText: 'Unable to load this page.' })).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveCount(0);
  await expect(page.getByText('No events', { exact: true })).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('inventory-recover-shortcuts')));
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('listitem')).toHaveCount(3);
});

test('inventory mounts without React warnings @fixture', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('/playwright/event-inventory');
  await expect(page.getByRole('listitem')).toHaveCount(3);
  expect(errors).toEqual([]);
});

test('natural keyboard search retains focus through criteria resets @fixture', async ({ page }) => {
  await page.goto('/playwright/event-inventory');
  const input = page.getByLabel('Find an event', { exact: true });
  await input.click();
  await page.keyboard.type('Harbor sessions', { delay: 35 });
  await expect(input).toHaveValue('Harbor sessions');
  await expect(input).toBeFocused();
  await expect(page.getByRole('listitem')).toHaveCount(2);
});

test('keyboard filtering retains focus and the next tab position @fixture', async ({ page }) => {
  await page.goto('/playwright/event-inventory');
  const drafts = page.getByRole('button', { name: 'Drafts', exact: true });
  await drafts.focus();
  await page.keyboard.press('Enter');
  await expect(drafts).toBeFocused();
  await expect(drafts).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('listitem')).toHaveCount(2);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Past', exact: true })).toBeFocused();
});

test('focus refresh retains the active search control @fixture', async ({ page }) => {
  await page.goto('/playwright/event-inventory');
  const input = page.getByLabel('Find an event', { exact: true });
  await input.fill('harbor');
  await input.focus();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('harbor');
  await page.keyboard.type(' sessions', { delay: 35 });
  await expect(input).toHaveValue('harbor sessions');
  await expect(page.getByRole('listitem')).toHaveCount(2);
});

for (const theme of ['light', 'dark'] as const) test(`inventory ${theme} state evidence @fixture`, async ({ page }, info) => {
  const { mkdir } = await import('node:fs/promises');
  const path = await import('node:path');
  const directory = path.resolve('../../docs/testing/assets/organizer-workspace-2026-10-22');
  await mkdir(directory, { recursive: true });
  await page.addInitScript(value => localStorage.setItem('vrdex-theme', value), theme);
  await page.goto('/playwright/event-inventory');
  await expect(page.getByRole('listitem')).toHaveCount(3);
  const capture = async (state: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: path.join(directory, `${info.project.name}-${theme}-${state}.png`), animations: 'disabled', fullPage: true, style: 'nextjs-portal { display: none !important; }' });
  };
  await page.getByLabel('Find an event', { exact: true }).focus();
  await capture('populated-focus');
  await page.getByLabel('Find an event', { exact: true }).fill('no matching event');
  await expect(page.getByText('No events', { exact: true })).toBeVisible();
  await capture('empty');
  await page.getByLabel('Find an event', { exact: true }).fill('slow');
  await expect(page.getByText('Loading events…', { exact: true })).toBeVisible();
  await capture('loading');
  await page.getByLabel('Find an event', { exact: true }).fill('failure');
  await expect(page.getByRole('alert').filter({ hasText: 'Unable to load this page.' })).toBeVisible();
  await capture('failure');
});
