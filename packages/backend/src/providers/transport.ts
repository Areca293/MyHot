import { Agent, Dispatcher1Wrapper } from "undici";

export const providerTransport = {
  // Node 24 fetch uses the dispatcher v1 interface. The workspace ships undici v8.
  dispatcher: new Dispatcher1Wrapper(new Agent({ keepAliveTimeout: 60_000, keepAliveMaxTimeout: 180_000, connectTimeout: 10_000, connections: 16 })),
};

export async function responseText(response: Response, maxBytes = 8 * 1024 * 1024) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size).toString("utf8");
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("Provider response exceeds size limit");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}
