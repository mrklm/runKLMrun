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
