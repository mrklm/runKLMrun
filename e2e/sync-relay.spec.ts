import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './helpers/protected-test';
import { activeDatabase } from './helpers/active-database';

/** Relais local simulé : le dossier synchronisé est une table en mémoire partagée par les deux postes. */
function simulatedRelay() {
  const folder = new Map<string, Buffer>();
  const writes: string[] = [];
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, PUT', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Private-Network': 'true' };
  async function connect(context: BrowserContext) {
    await context.route('http://127.0.0.1:47615/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname;
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (path === '/ping') return route.fulfill({ headers, json: { ok: true, service: 'runklmrun-relais', version: 1 } });
      if (path === '/fichiers') return route.fulfill({ headers, json: { files: [...folder].map(([name, data]) => ({ name, size: data.length, modified: 0 })) } });
      const name = decodeURIComponent(path.replace('/fichiers/', ''));
      if (request.method() === 'PUT') { folder.set(name, request.postDataBuffer()!); writes.push(name); return route.fulfill({ headers, json: { ok: true } }); }
      const data = folder.get(name);
      return data ? route.fulfill({ headers: { ...headers, 'Content-Type': 'application/gzip' }, body: data }) : route.fulfill({ status: 404, headers, json: { error: 'Fichier introuvable.' } });
    });
  }
  /** Tablette : le menu offre un canal WebKit au lieu du relais http (même dossier simulé). */
  async function connectBridge(context: BrowserContext) {
    await context.route('http://127.0.0.1:47615/**', route => route.abort()); // WebKitGTK bloque le relais http
    await context.exposeBinding('__runklmrunBridge', (_source, message: string) => {
      const request = JSON.parse(message) as { op: string; name?: string; data?: string };
      if (request.op === 'ping') return JSON.stringify({ ok: true, service: 'runklmrun-passerelle', version: 1 });
      if (request.op === 'list') return JSON.stringify({ files: [...folder].map(([name, data]) => ({ name, size: data.length, modified: 0 })) });
      if (request.op === 'read') return JSON.stringify(folder.has(request.name!) ? { data: folder.get(request.name!)!.toString('base64') } : { error: 'Fichier introuvable.', status: 404 });
      if (request.op === 'write') { folder.set(request.name!, Buffer.from(request.data!, 'base64')); writes.push(request.name!); return JSON.stringify({ ok: true }); }
      return JSON.stringify({ error: 'Opération inconnue.', status: 404 });
    });
    await context.addInitScript(() => {
      const target = window as unknown as { webkit: unknown; __runklmrunBridge: (message: string) => Promise<string> };
      target.webkit = { messageHandlers: { runklmrunSync: { postMessage: (message: string) => target.__runklmrunBridge(message) } } };
    });
  }
  return { folder, writes, connect, connectBridge };
}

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

test('relais local : raccordement confirmé, puis sortie transmise sans aucune manipulation', async ({ browser }) => {
  test.setTimeout(90_000);
  const relay = simulatedRelay();
  const inspironContext = await browser.newContext(), tabletContext = await browser.newContext();
  await relay.connect(inspironContext); await relay.connect(tabletContext);
  const inspiron = await inspironContext.newPage(), tablette = await tabletContext.newPage();

  await openSync(inspiron, 'Inspiron');
  await expect(inspiron.getByText('Active : le relais local de ce poste est joignable.', { exact: false })).toBeVisible();
  await expect(inspiron.getByRole('button', { name: 'Exporter le fichier de synchronisation' })).toHaveCount(0);
  await addSession(inspiron, 'synthetic-a', 'Sortie synthétique A');
  await inspiron.getByRole('button', { name: 'Synchroniser maintenant' }).click();
  await expect(inspiron.getByText('fichier de ce poste mis à jour', { exact: false })).toBeVisible();
  expect([...relay.folder.keys()]).toEqual(['runklmrun-synchro-inspiron.json.gz']);

  // Tablette neuve : le fichier de l'Inspiron est lu tout seul, le raccordement attend la confirmation.
  await openSync(tablette, 'Tablette');
  const preview = tablette.getByRole('region', { name: 'Aperçu de la synchronisation' });
  await expect(preview).toContainText('lu automatiquement dans le dossier synchronisé');
  await expect(preview).toContainText('Premier raccordement');
  await preview.getByRole('button', { name: 'Appliquer la synchronisation' }).click();
  await expect.poll(() => relay.folder.has('runklmrun-synchro-tablette.json.gz'), { timeout: 15_000 }).toBe(true);
  await tablette.goto('./#/courses');
  await expect(tablette.getByRole('link', { name: /Sortie réalisée : Sortie synthétique A/ })).toBeVisible();

  // Sortie saisie sur la tablette : son fichier est mis à jour quelques secondes plus tard, sans clic.
  await expect(tablette.locator('.splash-screen')).toHaveCount(0);
  const before = relay.writes.length;
  await addSession(tablette, 'synthetic-test', 'TEST');
  await expect.poll(() => relay.writes.slice(before), { timeout: 20_000 }).toContain('runklmrun-synchro-tablette.json.gz');
  await expect(tablette.getByRole('region', { name: 'Synchronisation entre postes' })).toHaveCount(0); // pas de rappel d'export

  // Réouverture de l'Inspiron : écran de lancement avec « Synchronisation en cours… », puis TEST présente.
  await inspiron.goto('./#/courses'); await inspiron.reload(); // vrai rechargement de la page
  await expect(inspiron.locator('.splash-screen')).toContainText('Synchronisation en cours…');
  await expect(inspiron.locator('.splash-screen')).toHaveCount(0, { timeout: 20_000 });
  await expect(inspiron.getByRole('link', { name: /Sortie réalisée : TEST,/ })).toBeVisible();
  expect(await inspiron.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('tablette (vue WebKit du menu) : synchronisation par la passerelle, sans relais http', async ({ browser }) => {
  test.setTimeout(90_000);
  const relay = simulatedRelay();
  const inspironContext = await browser.newContext(), tabletContext = await browser.newContext();
  await relay.connect(inspironContext); await relay.connectBridge(tabletContext);
  const inspiron = await inspironContext.newPage(), tablette = await tabletContext.newPage();

  await openSync(inspiron, 'Inspiron');
  await addSession(inspiron, 'synthetic-a', 'Sortie synthétique A');
  await inspiron.getByRole('button', { name: 'Synchroniser maintenant' }).click();
  await expect(inspiron.getByText('fichier de ce poste mis à jour', { exact: false })).toBeVisible();

  await openSync(tablette, 'Tablette');
  await expect(tablette.getByText('Active : le relais local de ce poste est joignable.', { exact: false })).toBeVisible();
  const preview = tablette.getByRole('region', { name: 'Aperçu de la synchronisation' });
  await expect(preview).toContainText('Premier raccordement');
  await preview.getByRole('button', { name: 'Appliquer la synchronisation' }).click();
  await expect.poll(() => relay.folder.has('runklmrun-synchro-tablette.json.gz'), { timeout: 15_000 }).toBe(true);
  await tablette.goto('./#/courses');
  await expect(tablette.getByRole('link', { name: /Sortie réalisée : Sortie synthétique A/ })).toBeVisible();
});
