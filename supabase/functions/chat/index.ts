import { handleChat } from "./handler.ts";
export { stitchContinuation } from "./handler.ts";

Deno.serve((request) => handleChat(request));
