import { getFigmaShaderContext } from "../../../payload-pilot/src/chat/figmaShaderGuidance.mjs";

// Compatibility with chat proxies deployed before skills became server-owned.
export function getChatSkillContext(mode) {
  return getFigmaShaderContext(mode);
}
