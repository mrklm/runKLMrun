/** Vecteur de versions : un compteur par poste. Un poste absent vaut 0. Indépendant des horloges. */
export type VersionVector = Readonly<Record<string, number>>;
export type VectorOrder = 'equal' | 'before' | 'after' | 'concurrent';

const validCounter = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

export function isVersionVector(value: unknown): value is VersionVector {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.entries(value).every(([device, counter]) => device.length > 0 && validCounter(counter));
}

/** Position de `a` par rapport à `b` : `before` signifie que `b` descend de `a`. */
export function compareVectors(a: VersionVector, b: VersionVector): VectorOrder {
  let aAhead = false, bAhead = false;
  for (const device of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const left = a[device] ?? 0, right = b[device] ?? 0;
    if (left > right) aAhead = true;
    else if (right > left) bAhead = true;
  }
  return aAhead ? (bAhead ? 'concurrent' : 'after') : bAhead ? 'before' : 'equal';
}

/** Plus petit vecteur qui descend des deux. */
export function mergeVectors(a: VersionVector, b: VersionVector): VersionVector {
  const merged: Record<string, number> = { ...a };
  for (const [device, counter] of Object.entries(b)) merged[device] = Math.max(merged[device] ?? 0, counter);
  return sortedVector(merged);
}

export function incrementVector(vector: VersionVector, device: string): VersionVector {
  if (!device) throw new Error('Identifiant de poste manquant.');
  return sortedVector({ ...vector, [device]: (vector[device] ?? 0) + 1 });
}

/** Ordre de clés stable, pour des empreintes et des fichiers identiques d'un poste à l'autre. */
function sortedVector(vector: Record<string, number>): VersionVector {
  return Object.fromEntries(Object.entries(vector).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}
