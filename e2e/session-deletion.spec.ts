import { expect, test } from './helpers/protected-test';
import type { Page } from '@playwright/test';
import { activeDatabase } from './helpers/active-database';

/** Crée la base du profil de test si besoin, jamais la base historique. */
async function writableActiveDatabase(page: Page) {
  await page.evaluate(async () => {
    const root = '/runKLMrun/src/storage/';
    const { bootstrapProfiles } = await import(/* @vite-ignore */ `${root}profile-bootstrap.ts`);
    const { isProfileActive, profileDatabaseName } = await import(/* @vite-ignore */ `${root}profile-registry.ts`);
    const { DATABASE_NAME, openDatabase } = await import(/* @vite-ignore */ `${root}database-connection.ts`);
    const { active } = await bootstrapProfiles();
    if (!isProfileActive(active) || active.databaseName !== profileDatabaseName(active.id) || active.databaseName === DATABASE_NAME) throw new Error('Base du profil actif invalide.');
    if ((await indexedDB.databases()).some(database => database.name === active.databaseName)) return;
    const database = await openDatabase(active.databaseName); database.close();
  });
  return activeDatabase(page);
}

for (const width of [390, 1280]) test(`suppression d’une sortie avec confirmation à ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('./#/parametres');
  await expect(page.locator('.splash-screen')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Profil actif', exact: true })).toBeVisible();
  const databaseName = await writableActiveDatabase(page);
  // Données synthétiques uniquement, dans la base du profil de test.
  await page.evaluate(async databaseName => {
    const { createSessionRepository } = await import(/* @vite-ignore */ '/runKLMrun/src/storage/database.ts');
    const repository = createSessionRepository(databaseName);
    await repository.addImported({ id: 'sortie-gardee', title: 'Sortie gardée', date: '2026-10-16', distanceMeters: 8000, durationSeconds: 2700 }, { id: 'sortie-gardee' });
    await repository.addImported({ id: 'sortie-test', title: 'Sortie TEST', date: '2026-10-17', distanceMeters: 1000, durationSeconds: 400 }, { id: 'sortie-test' });
  }, databaseName);

  await page.locator('summary', { hasText: 'Supprimer une sortie' }).click();
  const select = page.getByLabel('Sortie à supprimer');
  const remove = page.getByRole('button', { name: 'Supprimer cette sortie…' });
  await expect(remove).toBeDisabled();
  await expect(select.locator('option')).toHaveText(['Choisissez une sortie', '17/10/2026 — Sortie TEST — 1 km', '16/10/2026 — Sortie gardée — 8 km']);
  await select.selectOption('sortie-test');

  await remove.click();
  const dialog = page.getByRole('dialog', { name: 'Supprimer cette sortie ?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Annuler' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(select.locator('option')).toHaveCount(3);

  await remove.click();
  await dialog.getByRole('button', { name: 'Supprimer définitivement' }).click();
  await expect(page.getByText('La sortie « 17/10/2026 — Sortie TEST — 1 km » a été supprimée.')).toBeVisible();
  await expect(select.locator('option')).toHaveText(['Choisissez une sortie', '16/10/2026 — Sortie gardée — 8 km']);
  const remaining = await page.evaluate(async databaseName => {
    const { createSessionRepository } = await import(/* @vite-ignore */ '/runKLMrun/src/storage/database.ts');
    const repository = createSessionRepository(databaseName);
    return { sessions: (await repository.list()).map((session: { id: string }) => session.id), details: await repository.getDetails('sortie-test') ?? null };
  }, databaseName);
  expect(remaining).toEqual({ sessions: ['sortie-gardee'], details: null });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
