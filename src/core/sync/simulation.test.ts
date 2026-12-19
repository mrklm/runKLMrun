import { describe, expect, it } from 'vitest';
import { planMerge, recordLocalChanges, resolveConflict, type CurrentRecord, type IncomingRecord, type LedgerEntry } from './ledger';

/** Postes simulés, jamais de vraies données : saisies, suppressions et échanges dans un ordre aléatoire. */
interface Device { id: string; data: Map<string, string>; ledger: Map<string, LedgerEntry>; clock: number }
type ExchangeFile = Map<string, IncomingRecord<string>>;

function random(seed: number) {
  return () => { seed |= 0; seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const currentOf = (device: Device) => new Map([...device.data].map(([key, value]): [string, CurrentRecord<string>] => [key, { value, hash: `h:${value}` }]));
/** Horloges volontairement fausses et différentes : la synchro ne doit pas en dépendre. */
const now = (device: Device) => new Date(Date.UTC(2026, 0, 1) + (device.clock++ * 997 % 50) * 3_600_000 * ((device.id.charCodeAt(device.id.length - 1) % 3) - 1)).toISOString();
function capture(device: Device) { device.ledger = recordLocalChanges(device.ledger, currentOf(device), device.id, now(device)); }
function exportFile(device: Device): ExchangeFile {
  capture(device);
  return new Map([...device.ledger].map(([key, entry]) => [key, entry.hash === undefined ? { ...entry } : { ...entry, value: device.data.get(key)! }]));
}
function importFile(device: Device, file: ExchangeFile, choose: () => 'local' | 'incoming') {
  capture(device);
  const plan = planMerge(device.ledger, currentOf(device), file);
  const changes = [...plan.changes];
  for (const conflict of plan.conflicts) {
    const resolved = resolveConflict(conflict, choose(), device.id, now(device));
    plan.ledger.set(conflict.key, resolved.entry);
    if (resolved.change) changes.push(resolved.change);
  }
  for (const change of changes) if (change.action === 'put') device.data.set(change.key, change.value); else device.data.delete(change.key);
  device.ledger = plan.ledger;
  return plan.conflicts.length;
}

function simulate(deviceCount: number, seed: number, steps = 120) {
  const rand = random(seed), pick = <T,>(values: T[]) => values[Math.floor(rand() * values.length)];
  const devices: Device[] = Array.from({ length: deviceCount }, (_, i) => ({ id: `P${i}`, data: new Map(), ledger: new Map(), clock: 0 }));
  const files = new Map<string, ExchangeFile>();
  const keys = Array.from({ length: 6 }, (_, i) => `profil/sortie/${i}`);
  let value = 0, conflicts = 0;
  for (let step = 0; step < steps; step++) {
    const device = pick(devices), roll = rand();
    if (roll < 0.35) device.data.set(pick(keys), `v${value++}`);
    else if (roll < 0.45) device.data.delete(pick(keys));
    else if (roll < 0.5) { const key = pick(keys); if (device.data.has(key)) device.data.set(key, 'commune'); } // même saisie sur deux postes
    else if (roll < 0.7) files.set(device.id, exportFile(device));
    else { const other = pick(devices.filter(d => d !== device)); const file = files.get(other.id); if (file) conflicts += importFile(device, file, () => rand() < 0.5 ? 'local' : 'incoming'); }
  }
  // Retour à la maison : chacun exporte, un poste tranche tout, les autres adoptent, puis tour complet.
  for (const device of devices) files.set(device.id, exportFile(device));
  const [first, ...others] = devices;
  for (const other of others) conflicts += importFile(first, files.get(other.id)!, () => rand() < 0.5 ? 'local' : 'incoming');
  files.set(first.id, exportFile(first));
  for (const other of others) { importFile(other, files.get(first.id)!, () => { throw new Error('Conflit inattendu après résolution.'); }); files.set(other.id, exportFile(other)); }
  let lateConflicts = 0;
  for (const device of devices) for (const other of devices) if (device !== other) lateConflicts += importFile(device, files.get(other.id)!, () => 'local');
  return { devices, lateConflicts, conflicts };
}

describe('simulation multiposte', () => {
  for (const count of [2, 3, 4]) it(`${count} postes convergent après des échanges dans un ordre aléatoire`, () => {
    let resolved = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const { devices, lateConflicts, conflicts } = simulate(count, seed * 7919 + count);
      resolved += conflicts;
      expect(lateConflicts, `graine ${seed}`).toBe(0);
      const reference = JSON.stringify([...devices[0].data].sort());
      for (const device of devices) expect(JSON.stringify([...device.data].sort()), `graine ${seed}, ${device.id}`).toBe(reference);
      for (const device of devices) expect(exportFile(device), `registre ${device.id}, graine ${seed}`).toEqual(exportFile(devices[0]));
    }
    // La simulation n'a de valeur que si elle traverse de vrais conflits.
    expect(resolved).toBeGreaterThan(100);
    console.info(`${count} postes : ${resolved} conflits résolus sur 150 scénarios`);
  });

  it('un poste qui rejoint vide adopte tout, suppressions comprises, sans conflit', () => {
    const a: Device = { id: 'A', data: new Map([['x', '1'], ['y', '1']]), ledger: new Map(), clock: 0 };
    exportFile(a); a.data.delete('y');
    const mac: Device = { id: 'M', data: new Map(), ledger: new Map(), clock: 0 };
    expect(importFile(mac, exportFile(a), () => { throw new Error('conflit'); })).toBe(0);
    expect([...mac.data]).toEqual([['x', '1']]);
    mac.data.set('z', 'mac'); mac.data.delete('x');
    expect(importFile(a, exportFile(mac), () => { throw new Error('conflit'); })).toBe(0);
    expect([...a.data]).toEqual([['z', 'mac']]);
  });
});
