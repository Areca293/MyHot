import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { tracker } from "../modules/error-tracking/server.ts";

if (existsSync(".env")) process.loadEnvFile();
const { values } = parseArgs({ options: { "send-test": { type: "boolean" } } });
try {
  if (!process.env.SENTRY_DSN) throw new Error();
  const client = tracker(process.env);
  if (values["send-test"]) {
    await client.capture({ source: "api", phase: "request", msg: "test", error: new Error("MyHOT test") }, true);
    console.log("Sentry 已接收 [TEST]，请核对项目和收件箱");
  } else console.log("DSN 格式有效，未发送");
} catch {
  console.error("检查 SENTRY_DSN、采样率与连接");
  process.exitCode = 1;
}
