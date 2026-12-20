/**
 * Client du relais local (`tools/synchro/runklmrun_relais.py`) : il lit et écrit les fichiers
 * d'échange du dossier synchronisé à la place de la personne. Le relais ne connaît que des
 * fichiers ; le contrôle d'intégrité reste dans l'appli (`readExchangeFile`).
 * Il n'est contacté que si la synchronisation est activée sur ce poste.
 */
export const RELAY_ADDRESS = 'http://127.0.0.1:47615';
export interface RelayFile { name: string; size: number; modified: number }
export interface RelayClient {
  /** `false` si le relais est absent ou refusé (autorisation « réseau local » de Firefox). */
  ping(): Promise<boolean>;
  list(): Promise<RelayFile[]>;
  read(name: string): Promise<Blob>;
  write(name: string, file: Blob): Promise<void>;
}

export class RelayError extends Error {}

const FILE_NAME = /^runklmrun-synchro-[a-z0-9]+(?:-[a-z0-9]+)*\.json\.gz$/;
// Long délai : Firefox suspend la requête tant que l'autorisation « réseau local » n'a pas reçu de réponse.
const PING_TIMEOUT_MS = 120_000;
const REQUEST_TIMEOUT_MS = 30_000;

async function relayError(response: Response) {
  const body = await response.json().catch(() => undefined) as { error?: unknown } | undefined;
  return new RelayError(typeof body?.error === 'string' ? `Relais local : ${body.error}` : `Le relais local a répondu par une erreur (${response.status}).`);
}

export function createRelayClient(address = RELAY_ADDRESS, request: typeof fetch = (...args) => fetch(...args)): RelayClient {
  const call = (path: string, init: RequestInit = {}, timeout = REQUEST_TIMEOUT_MS) =>
    request(`${address}${path}`, { ...init, cache: 'no-store', signal: AbortSignal.timeout(timeout) });
  const checked = (name: string) => { if (!FILE_NAME.test(name)) throw new RelayError('Nom de fichier de synchronisation invalide.'); return encodeURIComponent(name); };
  return {
    async ping() {
      try {
        const response = await call('/ping', {}, PING_TIMEOUT_MS);
        if (!response.ok) return false;
        const body = await response.json() as { ok?: unknown; service?: unknown };
        return body.ok === true && body.service === 'runklmrun-relais';
      } catch { return false; }
    },
    async list() {
      const response = await call('/fichiers');
      if (!response.ok) throw await relayError(response);
      const body = await response.json() as { files?: unknown };
      if (!Array.isArray(body.files)) throw new RelayError('Réponse du relais local invalide.');
      return body.files.filter((file): file is RelayFile => typeof file?.name === 'string' && FILE_NAME.test(file.name)
        && typeof file.size === 'number' && typeof file.modified === 'number');
    },
    async read(name) {
      const response = await call(`/fichiers/${checked(name)}`);
      if (!response.ok) throw await relayError(response);
      return response.blob();
    },
    async write(name, file) {
      const response = await call(`/fichiers/${checked(name)}`, { method: 'PUT', headers: { 'Content-Type': 'application/gzip' }, body: file });
      if (!response.ok) throw await relayError(response);
    },
  };
}

/** Canal de messages offert par le programme hôte d'une vue WebKitGTK (menu de la tablette). */
export interface BridgeHandler { postMessage(message: string): Promise<unknown> }
type WebKitWindow = { webkit?: { messageHandlers?: Record<string, BridgeHandler | undefined> } };
export const BRIDGE_HANDLER = 'runklmrunSync';

export function findBridge(target: unknown = typeof window === 'undefined' ? undefined : window): BridgeHandler | undefined {
  const handler = (target as WebKitWindow | undefined)?.webkit?.messageHandlers?.[BRIDGE_HANDLER];
  return typeof handler?.postMessage === 'function' ? handler : undefined;
}

function toBase64(bytes: Uint8Array) {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}

/**
 * Même service que le relais, par la passerelle du programme hôte (`tools/synchro/runklmrun_passerelle.py`) :
 * WebKitGTK refuse qu'une page https contacte http://127.0.0.1.
 */
export function createBridgeClient(handler: BridgeHandler): RelayClient {
  async function send(message: Record<string, unknown>) {
    const raw = await handler.postMessage(JSON.stringify(message));
    let reply: Record<string, unknown>;
    try { reply = JSON.parse(String(raw)) as Record<string, unknown>; } catch { throw new RelayError('Réponse de la passerelle invalide.'); }
    if (typeof reply.error === 'string') throw new RelayError(`Passerelle locale : ${reply.error}`);
    return reply;
  }
  const checked = (name: string) => { if (!FILE_NAME.test(name)) throw new RelayError('Nom de fichier de synchronisation invalide.'); return name; };
  return {
    async ping() {
      try { const reply = await send({ op: 'ping' }); return reply.ok === true && reply.service === 'runklmrun-passerelle'; }
      catch { return false; }
    },
    async list() {
      const reply = await send({ op: 'list' });
      if (!Array.isArray(reply.files)) throw new RelayError('Réponse de la passerelle invalide.');
      return reply.files.filter((file): file is RelayFile => typeof file?.name === 'string' && FILE_NAME.test(file.name)
        && typeof file.size === 'number' && typeof file.modified === 'number');
    },
    async read(name) {
      const reply = await send({ op: 'read', name: checked(name) });
      if (typeof reply.data !== 'string') throw new RelayError('Réponse de la passerelle invalide.');
      return new Blob([Uint8Array.from(atob(reply.data), character => character.charCodeAt(0))]);
    },
    async write(name, file) {
      await send({ op: 'write', name: checked(name), data: toBase64(new Uint8Array(await file.arrayBuffer())) });
    },
  };
}

/** Passerelle du programme hôte si elle existe (tablette), sinon relais local en http (Firefox). */
export function createLocalSyncClient(): RelayClient {
  let client: RelayClient | undefined;
  // Choix au premier appel, pas au chargement du module : le canal est alors sûrement en place.
  const current = () => client ??= (() => { const bridge = findBridge(); return bridge ? createBridgeClient(bridge) : createRelayClient(); })();
  return {
    ping: () => current().ping(), list: () => current().list(),
    read: name => current().read(name), write: (name, file) => current().write(name, file),
  };
}
