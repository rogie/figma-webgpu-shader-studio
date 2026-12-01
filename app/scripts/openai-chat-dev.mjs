import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { onRequest } from "../functions/api/chat/openai.ts";

// Run the Pages route during local development and vite preview.
export function installOpenAIChatRoute(server) {
  server.middlewares.use(async (incoming, outgoing, next) => {
    if (incoming.url?.split("?")[0] !== "/api/chat/openai") return next();
    const connection = new AbortController();
    const disconnect = () => {
      if (!outgoing.writableFinished) connection.abort();
    };
    outgoing.once("close", disconnect);
    try {
      const request = new Request("http://localhost/api/chat/openai", {
        method: incoming.method,
        headers: incoming.headers,
        body: incoming.method === "POST" ? Readable.toWeb(incoming) : undefined,
        duplex: "half",
        signal: connection.signal,
      });
      const response = await onRequest({ request });
      if (connection.signal.aborted) {
        await response.body?.cancel();
        return;
      }
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.flushHeaders();
      if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing);
      else outgoing.end();
    } catch (error) {
      if (!connection.signal.aborted) next(error);
    } finally {
      outgoing.off("close", disconnect);
    }
  });
}
