import { blockLocalRelay, expect, test, type Page } from './helpers/protected-test';
import { activeDatabase } from './helpers/active-database';

async function openSync(page: Page, deviceName: string) {
  await page.goto('./#/parametres');
  await expect(page.locator('.splash-screen')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Profil actif', exact: true })).toBeVisible();
  await page.getByText('Synchronisation entre postes', { exact: true }).click();
  await page.getByLabel('Nom de ce poste').fill(deviceName);
  await page.getByRole('button', { name: 'Activer la synchronisation sur ce poste' }).click();
  await expect(page.getByText(`Ce poste : ${deviceName}.`)).toBeVisible();
}
async function addSession(page: Page, id: string, title: string) {
  const databaseName = await activeDatabase(page);
  await page.evaluate(async ({ databaseName, id, title }) => {
    const { createSessionRepository } = await import(/* @vite-ignore */ '/runKLMrun/src/storage/database.ts');
    await createSessionRepository(databaseName).save({ id, title, date: '2026-12-18', durationSeconds: 1800, distanceMeters: 5000 });
  }, { databaseName, id, title });
}
async function exportFile(page: Page) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exporter le fichier de synchronisation' }).click();
  return (await (await download).path())!;
}
async function importFile(page: Page, path: string) {
  await page.getByLabel('Fichier de synchronisation d’un autre poste').setInputFiles(path);
  const preview = page.getByRole('region', { name: 'Aperçu de la synchronisation' });
  await expect(preview).toBeVisible();
  return preview;
}

test('deux postes : premier raccordement de la tablette, puis sortie TEST renvoyée à l’Inspiron', async ({ browser }) => {
  const inspironContext = await browser.newContext(), tabletContext = await browser.newContext();
  await blockLocalRelay(inspironContext); await blockLocalRelay(tabletContext);
  const inspiron = await inspironContext.newPage();
  const tablette = await tabletContext.newPage();
  await openSync(inspiron, 'Inspiron');
  await addSession(inspiron, 'synthetic-a', 'Sortie synthétique A');
  const first = await exportFile(inspiron);

  await openSync(tablette, 'Tablette');
  const preview = await importFile(tablette, first);
  await expect(preview).toContainText('Fichier de « Inspiron »');
  await expect(preview).toContainText('Premier raccordement');
  await expect(preview).toContainText('Le profil vide de ce poste (« Profil principal ») sera retiré.');
  await preview.getByRole('button', { name: 'Appliquer la synchronisation' }).click();
  // Le profil vide actif est remplacé : la page des paramètres se recharge sur le profil reçu.
  const panel = tablette.locator('details').filter({ has: tablette.locator(':scope > summary', { hasText: 'Synchronisation entre postes' }) });
  await expect(async () => {
    if (await panel.getAttribute('open') === null) await panel.locator(':scope > summary').click();
    await expect(tablette.getByText('Dernier import :', { exact: false })).toContainText('fichier de « Inspiron »', { timeout: 1000 });
  }).toPass();
  await tablette.getByRole('navigation').getByRole('link', { name: 'Courses' }).click();
  await expect(tablette.getByRole('link', { name: /Sortie réalisée : Sortie synthétique A/ })).toBeVisible();
  await expect(tablette.getByRole('region', { name: 'Synchronisation entre postes' })).toHaveCount(0); // rien à exporter

  await addSession(tablette, 'synthetic-test', 'TEST');
  await expect(tablette.getByRole('region', { name: 'Synchronisation entre postes' })).toContainText('Des modifications n’ont pas encore été exportées');
  await tablette.goto('./#/parametres'); await tablette.getByText('Synchronisation entre postes', { exact: true }).click();
  const back = await exportFile(tablette);

  const returned = await importFile(inspiron, back);
  await expect(returned).toContainText('Fichier de « Tablette »');
  await expect(returned).not.toContainText('Premier raccordement');
  await expect(returned).toContainText('1 élément à ajouter');
  await returned.getByRole('button', { name: 'Appliquer la synchronisation' }).click();
  await expect(inspiron.getByText('Synchronisation appliquée : 1 ajout', { exact: false })).toBeVisible();
  await inspiron.getByRole('navigation').getByRole('link', { name: 'Courses' }).click();
  await expect(inspiron.getByRole('link', { name: /Sortie réalisée : TEST,/ })).toBeVisible();
  expect(await inspiron.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
