const projectIdPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export function resolveImportTarget(environment, confirmedTarget) {
  const { FIGMA_INFRA_ENV: infra, FIGMA_PROJECT_ID: projectId,
    FIGMA_ENVIRONMENT_NAME: environmentName } = environment;
  if ((infra !== "staging" && infra !== "production") || !projectIdPattern.test(projectId || "")) {
    throw new Error("Set FIGMA_INFRA_ENV and the intended Figma Cloud project ID.");
  }
  if (infra === "production") {
    if (!environmentName || !confirmedTarget) {
      throw new Error("Production requires FIGMA_ENVIRONMENT_NAME and --target production/<project-id>/<environment>.");
    }
    for (const name of [
      "FIGMA_CONTENT_API_CONTENT_SYSTEM_ID", "FIGMA_EID", "FIGMA_CONTENT_API_URL",
      "FIGMA_CONTENT_API_ACCESS_KEY", "FIGMA_DEV_JWT",
    ]) {
      if (environment[name]) {
        throw new Error(`Unset ${name} so the Figma CLI can resolve the confirmed production target.`);
      }
    }
  }
  const target = `${infra}/${projectId}/${environmentName || "production"}`;
  if (confirmedTarget && confirmedTarget !== target) {
    throw new Error("The confirmed target does not match the configured Figma Cloud project and environment.");
  }
  return target;
}
