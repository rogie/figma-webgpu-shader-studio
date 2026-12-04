import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const testKey = "shader-studio-content-fixture";

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

async function requestBytes(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function fieldValue(row, path) {
  if (path === "id") return row.id;
  return path.split(".").reduce((value, key) => value?.[key], row.doc || row.versionDoc);
}

function matches(row, where) {
  if (!where) return true;
  if (where.and) return where.and.every((clause) => matches(row, clause));
  if (where.or) return where.or.some((clause) => matches(row, clause));
  const value = fieldValue(row, where.path);
  switch (where.operator) {
    case "equals": return value === where.value;
    case "not_equals": return value !== where.value;
    case "contains": return typeof value === "string" && value.includes(where.value);
    case "exists": return (value != null) === where.value;
    case "in": return where.value.includes(value);
    case "not_in": return !where.value.includes(value);
    case "greater_than": return value > where.value;
    case "less_than": return value < where.value;
    default: throw new Error(`Unsupported Content API test filter: ${where.operator}`);
  }
}

function selection(rows, where, sort = []) {
  const clauses = Array.isArray(sort) ? sort : [sort];
  return rows.filter((row) => matches(row, where)).sort((first, second) => {
    for (const clause of clauses) {
      const descending = clause.startsWith("-");
      const path = clause.replace(/^-/, "");
      const a = fieldValue(first, path);
      const b = fieldValue(second, path);
      if (a !== b) return (a > b ? 1 : -1) * (descending ? -1 : 1);
    }
    return 0;
  });
}

/** Serve the actual Payload Content API adapter with an isolated fixture tenant. */
export async function startFakeContentApi() {
  const id = randomUUID();
  const collections = new Map();
  const versions = new Map();
  const objects = new Map();
  let origin;
  async function handle(request, response) {
    const { pathname, searchParams } = new URL(request.url, origin);
    if (pathname === "/fixture-object") {
      const key = searchParams.get("key");
      if (request.method === "PUT") {
        objects.set(key, { bytes: await requestBytes(request), type: request.headers["content-type"] });
        response.writeHead(200).end();
        return;
      }
      const object = objects.get(key);
      if (!object) return json(response, 404, { error: "Fixture object is missing." });
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || "");
      const length = object.bytes.length;
      if (range) {
        const start = Number(range[1]);
        const end = Math.min(range[2] ? Number(range[2]) : length - 1, length - 1);
        if (start > end) return response.writeHead(416, { "Content-Range": `bytes */${length}` }).end();
        const bytes = object.bytes.subarray(start, end + 1);
        response.writeHead(206, {
          "Content-Type": object.type, "Content-Length": bytes.length, "Accept-Ranges": "bytes",
          "Content-Range": `bytes ${start}-${end}/${length}`,
        }).end(bytes);
      } else {
        response.writeHead(200, { "Content-Type": object.type, "Content-Length": length, "Accept-Ranges": "bytes" }).end(object.bytes);
      }
      return;
    }
    if (request.headers["x-api-key"] !== testKey) return json(response, 401, { code: "unauthorized", message: "Fixture authorization is required." });
    const body = request.method === "POST" ? JSON.parse(await requestBytes(request)) : {};
    if (pathname === `/api/v0/content_systems/${id}/collections`) {
      if (request.method === "GET") return json(response, 200, { data: [...collections.keys()].map((id) => ({ id })) });
      if (!collections.has(body.id)) collections.set(body.id, []);
      if (!versions.has(body.id)) versions.set(body.id, []);
      return json(response, 200, { id: body.id });
    }
    if (pathname === "/api/v0/uploads/sign" || pathname === "/api/v0/uploads/download/sign") {
      const target = new URL("/fixture-object", origin);
      target.searchParams.set("key", `${body.collectionId}/${body.filename}`);
      return json(response, 200, { url: target.href });
    }
    if (body.contentSystemId !== id || !collections.has(body.collection)) {
      return json(response, 404, { code: "fixture_not_found", message: "Fixture collection is missing." });
    }
    const versionRequest = pathname.startsWith("/api/v1/document_versions:");
    const rows = (versionRequest ? versions : collections).get(body.collection);
    if (pathname === "/api/v1/document_versions:create") {
      const rowId = randomUUID();
      for (const row of rows) {
        if (row.versionDoc.parent === body.versionDoc.parent) row.versionDoc.latest = false;
      }
      const row = { id: rowId, contentSystemId: id, collection: body.collection, versionDoc: { ...body.versionDoc, id: rowId } };
      rows.push(row);
      return json(response, 200, { result: row });
    }
    if (pathname === "/api/v1/documents:create") {
      const uniqueFields = ["commitKey", "assetKey", "filename", ...(body.collection === "pilot-archive" ? ["key"] : [])]
        .filter((key) => body.doc[key]);
      if (rows.some((row) => row.id === body.doc.id || uniqueFields.some((key) => row.doc[key] === body.doc[key]))) {
        return json(response, 409, { code: "already_exists", message: "Fixture document already exists." });
      }
      const now = new Date().toISOString();
      const row = {
        id: body.doc.id, contentSystemId: id, collection: body.collection,
        doc: { createdAt: now, updatedAt: now, ...body.doc },
      };
      rows.push(row);
      return json(response, 200, { result: row });
    }
    const found = selection(rows, body.where, body.sort);
    if (pathname === "/api/v1/documents:find" || pathname === "/api/v1/document_versions:find") {
      const limit = body.limit || Math.max(found.length, 1);
      const page = body.page || 1;
      const data = found.slice((page - 1) * limit, page * limit);
      return json(response, 200, { result: {
        data, limit, page, totalDocs: found.length, totalPages: Math.ceil(found.length / limit),
        hasNextPage: page * limit < found.length, hasPrevPage: page > 1,
      } });
    }
    if (pathname.endsWith(":count")) return json(response, 200, { result: { count: found.length } });
    if (pathname.endsWith(":delete")) {
      (versionRequest ? versions : collections).set(body.collection, rows.filter((row) => !found.includes(row)));
      return json(response, 200, { result: { data: found } });
    }
    if (pathname === "/api/v1/documents:update") {
      const data = found.slice(0, body.limit || found.length).map((row) => {
        Object.assign(row.doc, body.doc);
        return row;
      });
      return json(response, 200, { result: { data } });
    }
    return json(response, 404, { code: "unsupported_fixture_request", message: `Fixture route is unavailable: ${pathname}` });
  }
  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      if (!response.headersSent) json(response, 500, { code: "fixture_failure", message: error.message });
      else response.end();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    get documentCount() { return [...collections.values()].reduce((count, rows) => count + rows.length, 0); },
    env: {
      FIGMA_API_BASE_URL: origin,
      FIGMA_CONTENT_API_URL: origin,
      FIGMA_CONTENT_API_CONTENT_SYSTEM_ID: id,
      FIGMA_CONTENT_API_ACCESS_KEY: testKey,
      FIGMA_EID: randomUUID(),
      PAYLOAD_SECRET: randomUUID(),
    },
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}
