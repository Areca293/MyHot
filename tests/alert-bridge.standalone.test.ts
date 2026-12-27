import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createBridge } from "../deploy/monitoring/alert-bridge/server.ts";

for (const provider of ["resend", "brevo"]) test(`bridge isolates WhatsApp errors and deduplicates both protocols with ${provider}`, async t => {
  const calls: { url: string; data: any }[] = [];
  const server = createBridge({
    WEBHOOK_HUB_KEY: "fixture", ALERT_EMAIL_PROVIDER: provider, ALERT_EMAIL_FROM: "from@example.com", ALERT_EMAIL_TO: "to@example.com",
    RESEND_API_KEY: "fixture", BREVO_API_KEY: "fixture", WHATSAPP_ACCESS_TOKEN: "fixture", WHATSAPP_PHONE_NUMBER_ID: "sender",
    WHATSAPP_TO: "recipient", WHATSAPP_TEMPLATE_NAME: "ops",
  }, async (url, init) => {
    calls.push({ url: String(url), data: JSON.parse(String(init?.body)) });
    if (String(url).includes("graph.facebook.com")) throw new Error("offline");
    return new Response(null, { status: 201 });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const post = async (path: string, value: unknown, key = "fixture") => (await fetch(base + path, {
    method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(value),
  })).status;
  assert.equal((await fetch(base + "/healthz")).status, 200);
  assert.equal(await post("/", {}, "wrong"), 401);
  assert.equal(await post("/", {}), 400);
  for (let i = 0; i < 2; i++) {
    assert.equal(await post("/tell", { key: "shared", text: "hello" }), 200);
    assert.equal(await post("/", { id: "shared", type: "alert.now", subject: "task", summary: "failed", detail: "job", link: "" }), 200);
  }
  assert.equal(calls.length, 4);
  const [email, wa, event] = calls;
  assert.equal(email.url, provider === "resend" ? "https://api.resend.com/emails" : "https://api.brevo.com/v3/smtp/email");
  assert.deepEqual(email.data.to, provider === "resend" ? ["to@example.com"] : [{ email: "to@example.com" }]);
  assert.equal(email.data.text ?? email.data.textContent, "hello");
  assert.match(event.data.subject, /failed/);
  assert.match(wa.url, /sender\/messages$/);
  assert.equal(wa.data.template.name, "ops");
  assert.equal(wa.data.template.components[0].parameters[0].text, "hello");
  for (let i = 0; i < 8; i++) assert.equal(await post("/tell", { key: String(i), text: "new" }), 200);
  assert.equal(await post("/tell", { key: "overflow", text: "new" }), 429);
  assert.equal(await post("/tell", { key: "shared", text: "hello" }), 200);
});
