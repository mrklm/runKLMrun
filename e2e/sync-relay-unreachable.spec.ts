import { expect, test } from './helpers/protected-test';

test('relais déjà utilisé puis injoignable : bandeau explicite, rien n’est perdu', async ({ page }) => {
  await page.goto('./#/parametres');
  await expect(page.locator('.splash-screen')).toHaveCount(0);
  await page.locator('summary', { hasText: 'Synchronisation entre postes' }).click();
  await page.getByLabel('Nom de ce poste').fill('Essai');
  await page.getByRole('button', { name: 'Activer la synchronisation sur ce poste' }).click();
  const banner = page.getByRole('region', { name: 'Synchronisation entre postes' });
  // Relais jamais vu sur cet appareil (échange manuel) : pas d'alerte.
  await page.reload();
  await expect(page.locator('.splash-screen')).toHaveCount(0, { timeout: 20_000 });
  await expect(banner.getByText('Synchronisation impossible', { exact: false })).toHaveCount(0);
  // Relais déjà utilisé ici, puis bloqué (Firefox) ou arrêté.
  await page.evaluate(() => localStorage.setItem('runklmrun.relais-connu', 'oui'));
  await page.reload();
  await expect(page.locator('.splash-screen')).toHaveCount(0, { timeout: 20_000 });
  await expect(banner.getByRole('alert')).toContainText('Synchronisation impossible : le relais local de ce poste ne répond pas.');
  await expect(banner.getByRole('button', { name: 'Recharger la page' })).toBeVisible();
});
