import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const [destination, ...owners] = process.argv.slice(2);
if (!destination || !owners.length || !owners.every((id) => idPattern.test(id))) {
  throw new Error("Usage: node export-supabase.mjs <new-private-directory> <authorized-owner-uuid> [...]");
}
const service = process.env.SHADER_STUDIO_SOURCE_DATABASE_SERVICE;
const token = process.env.SHADER_STUDIO_SOURCE_STORAGE_TOKEN;
if (!service || !token || !process.env.SHADER_STUDIO_SOURCE_STORAGE_URL) {
  throw new Error("Set SHADER_STUDIO_SOURCE_DATABASE_SERVICE, SHADER_STUDIO_SOURCE_STORAGE_URL and SHADER_STUDIO_SOURCE_STORAGE_TOKEN.");
}
const endpoint = new URL(process.env.SHADER_STUDIO_SOURCE_STORAGE_URL);
if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== "/") {
  throw new Error("Specify the authorized source storage HTTPS origin.");
}
const output = resolve(destination);
const selectedOwners = [...new Set(owners.map((id) => id.toLowerCase()))];
const selected = selectedOwners.map((id) => `'${id}'::uuid`).join(", ");
const query = `begin read only;
with selected_owners as (select unnest(array[${selected}]) as id),
 selected_shaders as (
   select s.* from public.shaders s join selected_owners o on o.id = s.owner_id
 ), scoped_users as (
   select u.id, case when u.email_confirmed_at is not null and lower(u.email) like '%@figma.com' then lower(u.email) end as email,
     nullif(u.raw_app_meta_data->>'figma_user_id', '') as figma_id
   from auth.users u join selected_owners o on o.id = u.id
 ), ownership as (
   select id, email, 'figma' as provider, figma_id as subject from scoped_users where figma_id is not null
   union all
   select i.user_id, u.email, 'github' as provider, i.provider_id as subject
   from auth.identities i join scoped_users u on u.id = i.user_id
   where i.provider = 'github' and i.provider_id is not null
   union all
   select id, email, 'email' as provider, email as subject from scoped_users where email is not null
 ), media as (
   select o.bucket_id as bucket, o.name as path, o.metadata->>'mimetype' as mime, (o.metadata->>'size')::bigint as size
   from storage.objects o join selected_shaders s on
     split_part(o.name, '/', 1) = s.owner_id::text and split_part(o.name, '/', 2) = s.id::text
   where o.bucket_id in ('shader-assets','shader-thumbnails','shader-plans')
 )
select jsonb_build_object(
 'version', 1,
 'owners', to_jsonb(array[${selected}]),
 'identities', coalesce((select jsonb_agg(ownership) from ownership), '[]'),
 'profiles', coalesce((select jsonb_agg(p) from public.profiles p join selected_owners o on o.id = p.id), '[]'),
 'shaders', coalesce((select jsonb_agg(s order by s.id) from selected_shaders s), '[]'),
 'versions', coalesce((select jsonb_agg(v order by v.shader_id, v.version_number) from public.shader_versions v join selected_shaders s on s.id = v.shader_id), '[]'),
 'builtPlans', coalesce((select jsonb_agg(jsonb_build_object('shaderId', b.shader_id, 'revision', b.plan_revision))
   from public.shader_plan_builds b join selected_shaders s on s.id = b.shader_id where b.built_state_revision is not null), '[]'),
 'assets', coalesce((select jsonb_agg(media order by bucket, path) from media), '[]')
);
commit;`;

const result = spawnSync("psql", ["--no-psqlrc", "--quiet", "--no-align", "--tuples-only", "--no-password", "--set", "ON_ERROR_STOP=1"], {
  env: { ...process.env, PGSERVICE: service },
  input: query, encoding: "utf8", maxBuffer: 128 * 1024 * 1024,
});
if (result.error?.code === "ENOENT") throw new Error("Install psql to export the authorized source database.");
if (result.status !== 0) throw new Error("The read-only source query failed. Verify the configured database service and export grants.");
const manifest = JSON.parse(result.stdout);
if (!manifest.shaders.length) throw new Error("No shader documents matched the authorized owners.");

await mkdir(output, { mode: 0o700 });
await mkdir(join(output, "files"), { mode: 0o700 });
const digests = new Set();
for (const asset of manifest.assets) {
  const path = [asset.bucket, ...asset.path.split("/")].map(encodeURIComponent).join("/");
  const response = await fetch(new URL(`/storage/v1/object/authenticated/${path}`, endpoint), {
    headers: { Authorization: `Bearer ${token}`, apikey: token },
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`Source storage rejected a required asset (${response.status}).`);
  const data = Buffer.from(await response.arrayBuffer());
  if (asset.size != null && data.byteLength !== asset.size) throw new Error("Source storage size does not match the export.");
  asset.size = data.byteLength;
  asset.sha256 = createHash("sha256").update(data).digest("hex");
  asset.mime ||= response.headers.get("content-type")?.split(";")[0] || "application/octet-stream";
  if (!digests.has(asset.sha256)) {
    await writeFile(join(output, "files", asset.sha256), data, { flag: "wx", mode: 0o600 });
    digests.add(asset.sha256);
  }
}
await writeFile(join(output, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
console.log(`Exported ${manifest.shaders.length} items, ${manifest.versions.length} versions, and ${manifest.assets.length} assets.`);
