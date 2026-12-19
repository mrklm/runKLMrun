import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { expect, test } from './helpers/protected-test';
import { activeDatabase } from './helpers/active-database';

for (const width of [390, 1280]) test(`synchronisation : activation, export et rappel à ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('./#/parametres');
  await expect(page.locator('.splash-screen')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Profil actif', exact: true })).toBeVisible();
  await page.getByText('Synchronisation entre postes', { exact: true }).click();
  const activate = page.getByRole('button', { name: 'Activer la synchronisation sur ce poste' });
  await expect(activate).toBeDisabled();
  await page.getByLabel('Nom de ce poste').fill('Poste de test');
  await activate.click();
  await expect(page.getByText('Ce poste : Poste de test.')).toBeVisible();
  await expect(page.getByText('Aucun export pour l’instant.', { exact: false })).toBeVisible();

  const first = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exporter le fichier de synchronisation' }).click();
  const download = await first;
  expect(download.suggestedFilename()).toBe('runklmrun-synchro-poste-de-test.json.gz');
  const document = JSON.parse(gunzipSync(await readFile((await download.path())!)).toString('utf8'));
  expect(document).toMatchObject({ format: 'runKLMrun-sync', formatVersion: 1, device: { deviceName: 'Poste de test' } });
  expect(document.records.map((r: { kind: string }) => r.kind)).toContain('profile');
  await expect(page.getByText('Fichier de synchronisation exporté', { exact: false })).toBeVisible();
  const reminder = page.getByRole('region', { name: 'Synchronisation entre postes' });
  await expect(reminder).toHaveCount(0);

  const databaseName = await activeDatabase(page);
  await page.evaluate(async databaseName => {
    const { createSessionRepository } = await import(/* @vite-ignore */ '/runKLMrun/src/storage/database.ts');
    await createSessionRepository(databaseName).save({ id: 'synthetic-sync', title: 'Sortie synthétique', date: '2026-12-18', durationSeconds: 1800, distanceMeters: 5000 });
  }, databaseName);
  await expect(reminder).toContainText('Des modifications n’ont pas encore été exportées');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  const second = page.waitForEvent('download');
  await reminder.getByRole('button', { name: 'Exporter maintenant' }).click();
  const exported = JSON.parse(gunzipSync(await readFile((await (await second).path())!)).toString('utf8'));
  expect(exported.records.find((r: { recordId: string }) => r.recordId === 'synthetic-sync')).toMatchObject({ kind: 'session', value: { title: 'Sortie synthétique' } });
  await expect(reminder).not.toContainText('Des modifications n’ont pas encore été exportées');
  await reminder.getByRole('button', { name: 'Fermer' }).click();
  await expect(reminder).toHaveCount(0);
});
