import { describe, expect, it } from 'vitest';
import { createBridgeClient, createRelayClient, findBridge, RelayError, type BridgeHandler } from './sync-relay';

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

describe('passerelle du menu de la tablette (vue WebKitGTK)', () => {
  function bridge(responder: (message: Record<string, unknown>) => unknown) {
    const sent: Record<string, unknown>[] = [];
    const handler: BridgeHandler = { async postMessage(message) { const parsed = JSON.parse(message); sent.push(parsed); return JSON.stringify(responder(parsed)); } };
    return { client: createBridgeClient(handler), sent, handler };
  }

  it('est trouvée seulement si le programme hôte offre le canal', () => {
    const handler: BridgeHandler = { postMessage: async () => '' };
    expect(findBridge({ webkit: { messageHandlers: { runklmrunSync: handler } } })).toBe(handler);
    expect(findBridge({ webkit: { messageHandlers: {} } })).toBeUndefined();
    expect(findBridge({})).toBeUndefined();
  });

  it('transporte un fichier binaire aller-retour en base64', async () => {
    const bytes = new Uint8Array(100_000).map((_, index) => (index * 7) % 256);
    let stored = '';
    const { client, sent } = bridge(message => {
      if (message.op === 'ping') return { ok: true, service: 'runklmrun-passerelle', version: 1 };
      if (message.op === 'write') { stored = String(message.data); return { ok: true }; }
      if (message.op === 'read') return { data: stored };
      return { files: [{ name: 'runklmrun-synchro-tablette.json.gz', size: 3, modified: 1 }, { name: 'autre.txt', size: 1, modified: 1 }] };
    });
    expect(await client.ping()).toBe(true);
    await client.write('runklmrun-synchro-tablette.json.gz', new Blob([bytes]));
    expect(new Uint8Array(await (await client.read('runklmrun-synchro-tablette.json.gz')).arrayBuffer())).toEqual(bytes);
    expect((await client.list()).map(file => file.name)).toEqual(['runklmrun-synchro-tablette.json.gz']);
    expect(sent.map(message => message.op)).toEqual(['ping', 'write', 'read', 'list']);
  });

  it('remonte les refus de la passerelle et refuse un nom invalide sans rien envoyer', async () => {
    const { client, sent } = bridge(() => ({ error: 'Page non autorisée.', status: 403 }));
    expect(await client.ping()).toBe(false);
    await expect(client.list()).rejects.toThrow('Passerelle locale : Page non autorisée.');
    await expect(client.write('../x.json.gz', new Blob(['x']))).rejects.toBeInstanceOf(RelayError);
    expect(sent).toHaveLength(2);
  });
});
