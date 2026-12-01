import assert from "node:assert/strict";
import test from "node:test";
import {
  createAndDeployFigmaShader,
  figmaShaderActionLabel,
  figmaShaderDescription,
  figmaShaderProgressMessage,
  figmaShaderSuccessMessage,
  figmaShaderUpdateMetadata,
  isLinkedFigmaShaderUnavailable,
} from "./figmaShaderSync.js";

test("Figma menu and toast labels reflect kind and linkage", () => {
  assert.equal(
    figmaShaderActionLabel({ linked: false, kind: "effect" }),
    "Create shader effect"
  );
  assert.equal(
    figmaShaderActionLabel({ linked: true, kind: "fill" }),
    "Update shader fill"
  );
  assert.equal(
    figmaShaderProgressMessage("create", "effect"),
    "Creating shader effect in Figma via MCP…"
  );
  assert.equal(
    figmaShaderSuccessMessage("update", "fill"),
    "Shader fill updated in Figma"
  );
});

test("replacement is offered only after Figma also fails to find the linked shader", async () => {
  const id = "shader-1";
  const toolError = (tool, message, shaderId = id) => Object.assign(new Error(message), {
    code: "figma_mcp_tool_error",
    details: { tool, id: shaderId },
  });
  const accessError = toolError("update_shader", [
    "Looks like you don't have edit access to this file. The file owner can share it with you and make you an editor.",
    "Figma Debug UUID: example",
  ].join("\n"));
  const unavailable = "This shader or generative plugin doesn't exist, or you don't have access to it.";

  assert.equal(await isLinkedFigmaShaderUnavailable(accessError, id, async (requestedId) => {
    assert.equal(requestedId, id);
    throw toolError("get_shader", unavailable);
  }), true);
  assert.equal(await isLinkedFigmaShaderUnavailable(accessError, id, async () => ({ id })), false);
  assert.equal(await isLinkedFigmaShaderUnavailable(accessError, id, async () => {
    throw toolError("get_shader", "Rate limit exceeded");
  }), false);
  assert.equal(await isLinkedFigmaShaderUnavailable(accessError, id, async () => {
    throw toolError("get_shader", unavailable, "other-shader");
  }), false);
  let lookedUp = false;
  const buildError = toolError("update_shader", "The shader build failed: invalid WGSL");
  assert.equal(await isLinkedFigmaShaderUnavailable(buildError, id, async () => {
    lookedUp = true;
  }), false);
  assert.equal(lookedUp, false);
});

test("create persists the scaffold link before deploying source", async () => {
  const events = [];
  const result = await createAndDeployFigmaShader({
    snapshot: {
      name: "Glow",
      description: "A warm glow blooms around the brightest details.",
      kind: "effect",
      mainTs: "export default function Effect() {}",
    },
    planKey: "organization::123",
    create: async (args) => {
      events.push(["create", args]);
      return { id: "shader-1", kind: "effect", version: null };
    },
    get: async (id) => events.push(["get", id]),
    update: async (args) => {
      events.push(["update", args]);
      return { id: "shader-1", kind: "effect", version: "v2" };
    },
    persistLink: async (link) => events.push(["persist", link]),
  });

  assert.deepEqual(
    events.map(([event]) => event),
    ["create", "persist", "get", "update", "persist"]
  );
  assert.equal(result.figma_shader_version, "v2");
  assert.equal(
    events.find(([event]) => event === "create")[1].description,
    "A warm glow blooms around the brightest details."
  );
  assert.deepEqual(events.find(([event]) => event === "update")[1], {
    id: "shader-1",
    kind: "effect",
    mainTs: "export default function Effect() {}",
    metadata: {
      name: "Glow",
      description: "A warm glow blooms around the brightest details.",
      isAnimated: false,
      usesMouse: false,
    },
    commitMessage: "Create Glow from Shader Studio",
    versionDescription: "Added Glow as a shader effect.",
    versionDetail: "The shader source renders without pointer input or an animation clock.",
  });
});

test("update metadata explicitly carries inferred animation and mouse flags", () => {
  assert.deepEqual(
    figmaShaderUpdateMetadata({
      name: "Cursor waves",
      description: "",
      kind: "fill",
      mainTs:
        "export function render(device, frame) { return frame.time + frame.mousePosition.x }",
    }),
    {
      name: "Cursor waves",
      description: "Shader fill created in Shader Studio.",
      isAnimated: true,
      usesMouse: true,
    }
  );
});

test("Figma creation falls back when no generated description exists", () => {
  assert.equal(
    figmaShaderDescription({ kind: "fill", description: "  " }),
    "Shader fill created in Shader Studio."
  );
});

test("a failed initial deploy leaves the created link available for retry", async () => {
  const persisted = [];
  await assert.rejects(
    createAndDeployFigmaShader({
      snapshot: {
        name: "Glow",
        kind: "effect",
        mainTs: "broken",
      },
      planKey: "organization::123",
      create: async () => ({ id: "shader-1", kind: "effect" }),
      update: async () => {
        throw new Error("Build failed");
      },
      persistLink: async (link) => persisted.push(link),
    }),
    /Build failed/
  );
  assert.deepEqual(persisted, [
    {
      figma_shader_id: "shader-1",
      figma_shader_kind: "effect",
      figma_shader_version: null,
    },
  ]);
});
