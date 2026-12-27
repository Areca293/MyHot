#!/usr/bin/env bash
set -u
cd "$(dirname "$0")/.."
uptime
free -h
df -h
docker compose ps -a
docker stats --no-stream
docker system df
for svc in web api; do
  echo "[$svc]"
  docker compose exec -T "$svc" node --input-type=module -e '
    const api = process.argv[1] === "api";
    const path = api ? "3001/api/internal/metrics" : "3000/internal/metrics";
    const secret = process.env.INTERNAL_API_SECRET;
    try {
      const r = await fetch("http://127.0.0.1:" + path, { redirect: "error", signal: AbortSignal.timeout(3000),
        headers: api && secret ? { "X-Internal-Api-Secret": secret } : {} });
      if (!r.ok) throw new Error();
      const json = await r.json();
      for (const key of ["hit_ratio","pg_checkout_ms","loop_p95_ms"]) if (Number.isFinite(json[key])) console.log(key, json[key]);
    } catch { console.warn("metrics unavailable"); }
  ' "$svc" || echo "容器不可用"
done
