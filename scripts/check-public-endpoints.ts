import http from "node:http";
import https from "node:https";
import { TLSSocket } from "node:tls";
import { parseArgs } from "node:util";
import monitors from "../deploy/monitoring/uptime/monitors.json" with { type: "json" };

function probe(base: URL, monitor: typeof monitors[number], timeout: number) {
  const started = Date.now();
  const { path, status, keyword, tlsDays } = monitor;
  const result = { path, status: 0, ms: 0, days: null as number | null, release: "", ok: false, error: "" };
  return new Promise<typeof result>(resolve => {
    const client = base.protocol === "https:" ? https : http;
    const signal = AbortSignal.timeout(timeout);
    function done(error = "") {
      resolve({ ...result, ms: Date.now() - started, error, ok: !error });
    }
    const req = client.get(new URL(path, base), { signal }, res => {
      result.status = res.statusCode ?? 0;
      if (res.socket instanceof TLSSocket) {
        result.days = Math.floor((Date.parse(res.socket.getPeerCertificate().valid_to) - Date.now()) / 86400000);
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { body += chunk; });
      res.on("error", () => done(signal.aborted ? "timeout" : "read"));
      res.on("end", () => {
        if (result.status !== status) return done("status");
        if (tlsDays && result.days !== null && !(result.days > tlsDays)) return done("TLS");
        if (path.startsWith("/api/")) {
          try {
            const json = JSON.parse(body);
            if (path === "/api/health") {
              if (json.db !== "ok" || typeof json.release !== "string" || !json.release.trim()) return done("db/release");
              result.release = json.release;
            } else if (path === "/api/readyz" ? json.ok !== true : !Array.isArray(json.items)) return done("body");
          } catch { return done("JSON"); }
        } else if (keyword && !body.includes(keyword)) return done("keyword");
        done();
      });
    });
    req.on("error", err => done(signal.aborted ? "timeout" : (err as NodeJS.ErrnoException).code ?? "request"));
  });
}

export async function checkEndpoints(origin: string, timeout = 10000) {
  const base = new URL(origin);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.href !== base.origin + "/" ||
      !Number.isInteger(timeout) || timeout <= 0 || timeout > 120000) throw new Error("请指定 HTTP(S) 站点根地址和 1–120000 毫秒超时");
  return Promise.all(monitors.map(m => probe(base, m, timeout)));
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    base: { type: "string", default: "https://myhot.xyz" }, timeout: { type: "string", default: "10000" }, json: { type: "boolean" },
  } });
  const results = await checkEndpoints(values.base, Number(values.timeout));
  if (values.json) console.log(JSON.stringify(results));
  else console.table(results);
  if (results.some(r => !r.ok)) process.exitCode = 1;
}
