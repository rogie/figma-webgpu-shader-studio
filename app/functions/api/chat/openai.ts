import { handleChat } from "../../../../supabase/functions/chat/handler.ts";

export function onRequest({ request }: { request: Request }) {
  return handleChat(request, { openAIStreamOnly: true });
}
