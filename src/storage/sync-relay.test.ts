import { describe, expect, it } from 'vitest';
import { createRelayClient, RelayError } from './sync-relay';

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
function client(responder: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; method: string }[] = [];
  const relay = createRelayClient('http://127.0.0.1:47615', (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), method: init.method ?? 'GET' });
    return responder(String(input), init);
  }) as typeof fetch);
  return { relay, calls };
}

describe('client du relais local', () => {
  it('reconnaît le relais runKLMrun et rien d’autre', async () => {
    expect(await client(() => json({ ok: true, service: 'runklmrun-relais', version: 1 })).relay.ping()).toBe(true);
    expect(await client(() => json({ ok: true, service: 'autre' })).relay.ping()).toBe(false);
    expect(await client(() => { throw new TypeError('NetworkError'); }).relay.ping()).toBe(false);
    expect(await client(() => json({ error: 'Hôte refusé.' }, 403)).relay.ping()).toBe(false);
  });

  it('liste seulement les fichiers d’échange valides', async () => {
    const { relay } = client(() => json({ files: [
      { name: 'runklmrun-synchro-tablette.json.gz', size: 10, modified: 1 },
      { name: '../secret.json.gz', size: 1, modified: 1 },
      { name: 'runklmrun-synchro-mac.json.gz', size: 'x', modified: 1 },
    ] }));
    expect(await relay.list()).toEqual([{ name: 'runklmrun-synchro-tablette.json.gz', size: 10, modified: 1 }]);
  });

  it('lit et écrit un fichier, refuse un nom invalide sans rien envoyer', async () => {
    const { relay, calls } = client((_url, init) => init.method === 'PUT' ? json({ ok: true }) : new Response(new Blob(['abc'])));
    await relay.write('runklmrun-synchro-inspiron.json.gz', new Blob(['x']));
    expect(await (await relay.read('runklmrun-synchro-tablette.json.gz')).text()).toBe('abc');
    await expect(relay.read('../../etc/passwd')).rejects.toBeInstanceOf(RelayError);
    expect(calls).toEqual([
      { url: 'http://127.0.0.1:47615/fichiers/runklmrun-synchro-inspiron.json.gz', method: 'PUT' },
      { url: 'http://127.0.0.1:47615/fichiers/runklmrun-synchro-tablette.json.gz', method: 'GET' },
    ]);
  });

  it('transmet le message d’erreur du relais', async () => {
    const { relay } = client(() => json({ error: 'Le dossier synchronisé est absent.' }, 503));
    await expect(relay.list()).rejects.toThrow('Relais local : Le dossier synchronisé est absent.');
  });
});
