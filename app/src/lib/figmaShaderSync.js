import { inferFeatures } from "../runtime/params.js";

export function figmaShaderKindLabel(kind) {
  return kind === "fill" ? "fill" : "effect";
}

export function figmaShaderActionLabel({ linked, kind }) {
  return `${linked ? "Update" : "Create"} shader ${figmaShaderKindLabel(kind)}`;
}

export function figmaShaderProgressMessage(operation, kind) {
  return `${
    operation === "create" ? "Creating" : "Updating"
  } shader ${figmaShaderKindLabel(kind)} in Figma via MCP…`;
}

export function figmaShaderSuccessMessage(operation, kind) {
  return `Shader ${figmaShaderKindLabel(kind)} ${
    operation === "create" ? "created" : "updated"
  } in Figma`;
}

function shaderToolErrorStartsWith(error, tool, id, message) {
  return error?.code === "figma_mcp_tool_error" &&
    error.details?.tool === tool && error.details.id === id &&
    typeof error.message === "string" && error.message.startsWith(message);
}

export async function isLinkedFigmaShaderUnavailable(error, id, get) {
  if (!shaderToolErrorStartsWith(error, "update_shader", id,
    "Looks like you don't have edit access to this file.")) return false;

  try {
    await get(id);
    return false;
  } catch (lookupError) {
    // Figma gives the same lookup response for deleted and inaccessible shaders.
    return shaderToolErrorStartsWith(lookupError, "get_shader", id,
      "This shader or generative plugin doesn't exist, or you don't have access to it.");
  }
}

export function figmaShaderDescription(snapshot) {
  const description =
    typeof snapshot?.description === "string"
      ? snapshot.description.replace(/\s+/g, " ").trim().slice(0, 1000)
      : "";
  return (
    description ||
    `Shader ${figmaShaderKindLabel(snapshot?.kind)} created in Shader Studio.`
  );
}

export function figmaShaderUpdateMetadata(snapshot) {
  const inferred = inferFeatures(snapshot?.mainTs || snapshot?.source || "");
  return {
    name:
      typeof snapshot?.name === "string" && snapshot.name.trim()
        ? snapshot.name.trim()
        : "Untitled Shader",
    description: figmaShaderDescription(snapshot),
    isAnimated:
      typeof snapshot?.features?.isAnimated === "boolean"
        ? snapshot.features.isAnimated
        : inferred.isAnimated,
    usesMouse:
      typeof snapshot?.features?.usesMouse === "boolean"
        ? snapshot.features.usesMouse
        : inferred.usesMouse,
  };
}

export function figmaShaderVersionNotes(snapshot, metadata, operation) {
  const kind = figmaShaderKindLabel(snapshot.kind);
  const versionDescription = operation === "create"
    ? `Added ${metadata.name} as a shader ${kind}.`
    : `Updated the shader ${kind} ${metadata.name}.`;
  const source = snapshot.mainTs || snapshot.source || "";
  const inputs = [];
  if (metadata.usesMouse) {
    inputs.push(/\bmousePosition\s*(?:\?\.|\.)\s*down\b/.test(source)
      ? "primary-button press state"
      : "pointer input");
  }
  if (metadata.isAnimated) inputs.push("the animation clock");
  const versionDetail = inputs.length
    ? `The shader reads ${inputs.join(" and ")} at render time.`
    : "The shader source renders without pointer input or an animation clock.";
  return { versionDescription, versionDetail };
}

export async function createAndDeployFigmaShader({
  snapshot,
  planKey,
  create,
  get,
  update,
  persistLink,
}) {
  const metadata = figmaShaderUpdateMetadata(snapshot);
  const created = await create({
    name: metadata.name,
    description: metadata.description,
    planKey,
    kind: snapshot.kind,
  });
  const link = {
    figma_shader_id: created.id,
    figma_shader_kind: snapshot.kind,
    figma_shader_version: created.version || null,
  };
  await persistLink(link);
  if (typeof get === "function") {
    await get(created.id);
  }
  const deployed = await update({
    id: created.id,
    kind: snapshot.kind,
    mainTs: snapshot.mainTs,
    metadata,
    commitMessage: `Create ${metadata.name} from Shader Studio`,
    ...figmaShaderVersionNotes(snapshot, metadata, "create"),
  });
  const deployedLink = {
    ...link,
    figma_shader_version: deployed.version || created.version || null,
  };
  await persistLink(deployedLink);
  return deployedLink;
}
