import { expect, test } from './helpers/protected-test';

for (const width of [390, 1280]) test(`paramètres : mode tablette et sections refermées en quittant l’onglet à ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('./#/parametres');
  await expect(page.locator('.splash-screen')).toHaveCount(0);
  const backups = page.locator('details', { has: page.locator(':scope > summary', { hasText: 'Données et sauvegardes' }) });
  const sync = page.locator('details', { has: page.locator(':scope > summary', { hasText: 'Synchronisation entre postes' }) });

  // Sans le mode tablette, un toucher hors du titre ne déplie rien.
  await backups.click({ position: { x: 8, y: 8 } });
  await expect(backups).not.toHaveAttribute('open');

  const toggle = page.getByLabel('Activer le mode tablette sur cet appareil');
  await toggle.check();
  await expect(page.locator('html')).toHaveAttribute('data-tablet', 'on');
  await backups.click({ position: { x: 8, y: 8 } });
  await expect(backups).toHaveAttribute('open', '');
  expect((await page.getByRole('button', { name: 'Exporter mes données' }).boundingBox())!.height).toBeGreaterThanOrEqual(56);
  await sync.locator(':scope > summary').click();
  await expect(sync).toHaveAttribute('open', '');

  // En quittant l'onglet, les sections dépliées se referment.
  await page.getByRole('navigation').getByRole('link', { name: 'Aide', exact: true }).click();
  await page.getByRole('navigation').getByRole('link', { name: 'Paramètres', exact: true }).click();
  await expect(backups).not.toHaveAttribute('open');
  await expect(sync).not.toHaveAttribute('open');

  // Le réglage est conservé sur cet appareil après rechargement.
  await page.reload();
  await expect(page.locator('.splash-screen')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-tablet', 'on');
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(page.locator('html')).not.toHaveAttribute('data-tablet');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
