import assert from "node:assert/strict";
import test from "node:test";
import { resolveImportTarget } from "./import-target.mjs";

const project = "e44b4148-5fe0-4557-9cc4-cd9e12698566";
const config = {
  FIGMA_INFRA_ENV: "production",
  FIGMA_PROJECT_ID: project,
  FIGMA_ENVIRONMENT_NAME: "production",
};
const target = `production/${project}/production`;

test("production migration must name the exact project, infrastructure, and environment", () => {
  assert.equal(resolveImportTarget(config, target), target);
  assert.throws(() => resolveImportTarget(config), /Production requires/);
  assert.throws(() => resolveImportTarget({ ...config, FIGMA_ENVIRONMENT_NAME: "" }, target), /Production requires/);
  assert.throws(() => resolveImportTarget(config, `staging/${project}/production`), /does not match/);
  assert.throws(() => resolveImportTarget(config, `production/${project}/preview`), /does not match/);
});

test("production migration rejects adapter overrides that could bypass project selection", () => {
  assert.throws(() => resolveImportTarget({ ...config, FIGMA_CONTENT_API_URL: "https://unexpected.example" }, target), /Unset FIGMA_CONTENT_API_URL/);
  assert.throws(() => resolveImportTarget({ ...config, FIGMA_EID: "another-environment" }, target), /Unset FIGMA_EID/);
});

test("existing staging imports continue to target staging", () => {
  assert.equal(resolveImportTarget({ ...config, FIGMA_INFRA_ENV: "staging" }), `staging/${project}/production`);
});
