// Shared provider health for model failover. The existing receipt claim serializes admission;
// settings retain the open circuit and the single recovery probe across workers and restarts.
import { randomUUID } from "node:crypto";
import { sql, type Db } from "../db.ts";
import { closedModelCircuit, nextModelCircuitFailure, type ModelCircuit } from "../lib/circuit.ts";
import { ProviderRejectedError } from "./receipts.ts";

const FAILURE_WINDOW_MS = 5 * 60_000;
const OPEN_MS = 5 * 60_000;
const FAILURE_LIMIT = 10;
const keyOf = (service: string) => `model.circuit.${service}`;
const dirtyServices = new Set<string>();
const paused = new Map<string, number>();

export function checkLocalCircuit(service: string) {
  const until = paused.get(service);
  if (until && until > Date.now()) throw new CircuitOpenError(service);
  paused.delete(service);
}

export async function releaseProbe(service: string, probe: string) {
  await sql`UPDATE settings SET value = value || '{"probe":null,"probeUntil":0}'::jsonb, updated_at = now()
    WHERE key = ${keyOf(service)} AND value->>'probe' = ${probe}`;
  paused.delete(service);
}

export type { ModelCircuit };

export function activeCircuitUntil(state: ModelCircuit | undefined, now = Date.now()): number | null {
  const until = state?.openUntil ? Math.max(state.openUntil, state.probeUntil) : 0;
  return until > now ? until : null;
}

export interface CircuitPermit { probe: string | null; dirty?: boolean }

export class CircuitOpenError extends ProviderRejectedError {
  constructor(service: string) { super(`${service} temporarily paused after repeated transport failures`, 503, true); }
}

/** Called inside paidRequest's service lock, before recording a paid attempt. */
export async function enterModelCircuit(tx: Db, service: string, timeoutMs: number, reserve?: () => Promise<void>): Promise<CircuitPermit> {
  const key = keyOf(service);
  const [row] = await tx<{ value: ModelCircuit }[]>`SELECT value FROM settings WHERE key = ${key} FOR UPDATE`;
  const state = row?.value ?? closedModelCircuit();
  if (!row) await tx`INSERT INTO settings (key, value, updated_by) VALUES (${key}, ${tx.json(state)}, 'model.circuit')`;
  const dirty = state.failures > 0 || state.openUntil > 0;
  if (dirty) dirtyServices.add(service);
  const until = activeCircuitUntil(state);
  if (until) {
    paused.set(service, Math.min(until, Date.now() + 1000));
    throw new CircuitOpenError(service);
  }
  await reserve?.();
  if (!state.openUntil) return { probe: null, dirty };
  const now = Date.now();
  state.probe = randomUUID();
  state.probeUntil = now + timeoutMs;
  await tx`UPDATE settings SET value = ${tx.json(state)}, updated_at = now() WHERE key = ${key}`;
  return { probe: state.probe, dirty: true };
}

/** Only actual HTTP attempts report health. Cached answers and local refusals cannot restore it. */
export async function recordModelHealth(service: string, permit: CircuitPermit, unavailable: boolean): Promise<void> {
  if (unavailable) dirtyServices.add(service);
  if (!unavailable && !permit.probe && !permit.dirty && !dirtyServices.has(service)) return;
  await sql.begin(async tx => {
    const key = keyOf(service);
    const [row] = await tx<{ value: ModelCircuit }[]>`SELECT value FROM settings WHERE key = ${key} FOR UPDATE`;
    const state = row?.value ?? closedModelCircuit();
    // A call admitted before opening, or a probe whose lease was replaced, cannot close the circuit.
    if (state.openUntil && (!permit.probe || state.probe !== permit.probe)) return;
    if (!state.openUntil && permit.probe) return;
    if (!unavailable) {
      if (state.failures || state.openUntil) await tx`UPDATE settings SET value = ${tx.json(closedModelCircuit())}, updated_at = now() WHERE key = ${key}`;
      dirtyServices.delete(service);
      return;
    }
    const next = nextModelCircuitFailure(state, { probe: Boolean(permit.probe), windowMs: FAILURE_WINDOW_MS, limit: FAILURE_LIMIT, openMs: OPEN_MS });
    if (row) await tx`UPDATE settings SET value = ${tx.json(next)}, updated_at = now() WHERE key = ${key}`;
    else await tx`INSERT INTO settings (key, value, updated_by) VALUES (${key}, ${tx.json(next)}, 'model.circuit')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    // A success may have cleared the mark while this failure waited for the row lock.
    dirtyServices.add(service);
  }).catch((error: unknown) => {
    // A rolled-back reset must consult the persisted state on the next success.
    dirtyServices.add(service);
    throw error;
  });
}

export async function modelCircuits(): Promise<Record<string, ModelCircuit>> {
  const rows = await sql<{ key: string; value: ModelCircuit }[]>`SELECT key, value FROM settings WHERE key LIKE 'model.circuit.%'`;
  return Object.fromEntries(rows.map(row => [row.key.slice("model.circuit.".length), row.value]));
}
