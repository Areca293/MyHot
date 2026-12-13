// Coalesce cold quotes and refresh near expiry. Admission rechecks the persisted quote.
const pending = new Map<string, Promise<void>>();
const failed = new Map<string, { at: number; error: unknown }>();

export async function refreshPrice(key: string, verifiedAt: number | undefined, ttl: number, refresh: () => Promise<void>) {
  const age = Date.now() - (verifiedAt ?? 0);
  const current = age >= 0 && age < ttl;
  const failure = failed.get(key);
  if (failure && Date.now() >= failure.at && Date.now() - failure.at < 15_000) throw failure.error;
  if (current && age < ttl * 0.8) return;
  let flight = pending.get(key);
  if (!flight) {
    flight = refresh().then(() => { failed.delete(key); }, error => {
      failed.set(key, { at: Date.now(), error });
      throw error;
    }).finally(() => pending.delete(key));
    pending.set(key, flight);
  }
  if (current) void flight.catch(() => {});
  else await flight;
}
