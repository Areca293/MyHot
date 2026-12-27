import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
if (existsSync(".env")) process.loadEnvFile();
const { values } = parseArgs({ options: { "send-test": { type: "boolean" } } });
const url = URL.parse(process.env.WEBHOOK_HUB_URL ?? "");
const key = process.env.WEBHOOK_HUB_KEY;
if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || !key || !/^[!-~]+$/.test(key)) {
  console.error("检查 WEBHOOK_HUB_URL 和 WEBHOOK_HUB_KEY");
  process.exitCode = 1;
} else if (values["send-test"]) {
  const response = await fetch(new URL("/tell", url), {
    method: "POST", redirect: "error", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ key: crypto.randomUUID(), text: "[TEST] MyHOT 告警通道测试" }), signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  await response?.body?.cancel();
  console.log("Hub HTTP", response?.status ?? "连接失败");
  if (response?.status !== 200) process.exitCode = 1;
} else console.log("配置格式有效，未发送");
