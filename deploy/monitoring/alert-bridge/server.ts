import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

type Env = NodeJS.ProcessEnv;
const digest = (s: string) => createHash("sha256").update(s).digest();
const log = (channel: string, status: number) => console.log(JSON.stringify({ channel, status }));

export function createBridge(env: Env, send: typeof fetch = fetch) {
  if (!env.WEBHOOK_HUB_KEY?.trim()) throw new Error("Missing WEBHOOK_HUB_KEY");
  const token = digest(`Bearer ${env.WEBHOOK_HUB_KEY}`);
  const from = env.ALERT_EMAIL_FROM;
  const to = env.ALERT_EMAIL_TO;
  const provider = env.ALERT_EMAIL_PROVIDER;
  if (provider && (!from || !to || !(provider === "resend" ? env.RESEND_API_KEY : provider === "brevo" && env.BREVO_API_KEY))) {
    throw new Error("Invalid email configuration");
  }
  async function post(channel: string, url: string, headers: Record<string, string>, data: unknown) {
    try {
      const res = await send(url, { method: "POST", redirect: "error", headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(data), signal: AbortSignal.timeout(10000) });
      await res.body?.cancel();
      log(channel, res.status);
    } catch { log(channel, 0); }
  }
  function dispatch(text: string) {
    const subject = `[MyHOT] ${text.split(/[\r\n]/)[0].slice(0, 100)}`;
    if (provider === "resend") {
      void post(provider, "https://api.resend.com/emails", { authorization: `Bearer ${env.RESEND_API_KEY}` }, { from, to: [to], subject, text });
    } else if (provider === "brevo") {
      void post(provider, "https://api.brevo.com/v3/smtp/email", { "api-key": env.BREVO_API_KEY! },
        { sender: { email: from }, to: [{ email: to }], subject, textContent: text });
    } else if (!env.ALERT_WEBHOOK_URL) log("disabled", 200);
    if (env.ALERT_WEBHOOK_URL) void post("webhook", env.ALERT_WEBHOOK_URL, {}, { subject, text });
    if (provider && env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID && env.WHATSAPP_TO && env.WHATSAPP_TEMPLATE_NAME) {
      void post("whatsapp", `https://graph.facebook.com/v23.0/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
        { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}` }, {
          messaging_product: "whatsapp", to: env.WHATSAPP_TO, type: "template",
          template: { name: env.WHATSAPP_TEMPLATE_NAME, language: { code: env.WHATSAPP_LANGUAGE || "zh_CN" },
            components: [{ type: "body", parameters: [{ type: "text", text: text.replace(/\s+/g, " ").slice(0, 800) }] }] },
        });
    }
  }

  const seen = new Map<string, number>();
  const recent: number[] = [];
  return createServer({ requestTimeout: 15000 }, async (req, res) => {
    const reply = (status: number) => { res.writeHead(status); res.end(); };
    if (req.method === "GET" && req.url === "/healthz") return reply(200);
    if (req.method !== "POST" || (req.url !== "/" && req.url !== "/tell")) return reply(404);
    if (!timingSafeEqual(token, digest(req.headers.authorization ?? ""))) return reply(401);
    try {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (Buffer.byteLength(body) > 65536) return reply(413);
      }
      const message = JSON.parse(body);
      const tell = req.url === "/tell";
      const id = tell ? message.key : message.id;
      const fields = tell ? [message.text] : [message.summary, message.detail, message.link];
      if (typeof id !== "string" || !id || id.length > 512 || fields.some(v => typeof v !== "string") || !fields[0].trim()) return reply(400);
      const key = req.url + ":" + id;
      const now = Date.now();
      if ((seen.get(key) ?? 0) > now) return reply(200);
      while (recent.length && recent[0] <= now - 60000) recent.shift();
      if (recent.length >= 10) return reply(429);
      recent.push(now);
      seen.delete(key);
      seen.set(key, now + 86400000);
      if (seen.size > 4096) seen.delete(seen.keys().next().value!);
      reply(200);
      dispatch(fields.join("\n"));
    } catch { reply(400); }
  });
}

if (import.meta.main) createBridge(process.env).listen(8787, "0.0.0.0");
