# Shader Studio Payload Pilot

The [Figma staging pilot](https://shader-studio-payload-pilot.pung.site/) uses a
separate managed Payload tenant. It stores a synthetic fill, grain setting, and
PNG fixture. It uses a browser session cookie to distinguish the owner from a
viewer. Okta controls entry to the whole site, including shared links.

Create a test composition, change its fill or grain, and save a checkpoint.
Share the saved snapshot and open its read-only link. Restore an earlier
checkpoint and update the shared snapshot to publish the restored version.
Two tabs with the same editor URL can test a competing save. The second save
from an outdated revision should ask you to reload.

## Build and test

Use Node 24.22.3 or newer within the Node 24 line. Run `npm ci` in this folder.
For local testing, use the existing staging project's ID in `.env` as
`FIGMA_PROJECT_ID`, set `FIGMA_INFRA_ENV=staging`, and log in using
`npx payloadcms-figma login --infra-env staging`. Keep `.env` out of Git.

```sh
FIGMA_EXTRACT_SCHEDULES=true npm run build
npm start -- --hostname 127.0.0.1 --port 4392
```

From a second terminal, run `npm run smoke -- http://127.0.0.1:4392`.
The smoke test writes synthetic records to this staging tenant. It verifies
one winner for simultaneous saves, no state change on invalid input,
owner-only draft and image reads, shared image bytes, restore, republish, and
unshare. The server requires the managed Content API adapter for these routes.

To redeploy to the linked staging project after building, run:

```sh
npx payloadcms-figma deploy --yes --skip-build --adapter nextjs --output .next --infra-env staging
```

## Migration finding

The managed adapter accepted two simultaneous conditional updates from the same
revision in the first test. The pilot instead appends immutable revisions. A
unique key for the composition and next revision lets only one competing write
win. Each write includes the document, checkpoint history, current share
snapshot, and media reference.

This verifies the persistence pattern with test data. See the Splat archive
below for the WebGPU and media checks on a real composition. The account-based editor uses the same append-only persistence pattern.

## Real composition archive

[Splat on Figma staging](https://shader-studio-payload-pilot.pung.site/imported/683bc19e-ea4f-4e3a-8445-40fb52cbd082) stores the original composition, six original checkpoint records, and three original files. Enter the separate owner code to view history and restore version 6. Versions 1–5 are preserved with their original incomplete snapshot metadata. Restore appends a new pilot revision, and **Back to original saved composition** selects the initial imported document.

**Share with viewer code** makes a selected snapshot available only to someone with the matching code who can enter through Okta. The owner can revoke access to the shared snapshot.

The archive uses Shader Studio's WebGPU viewer to render Splat. The original snapshot uses the bundled still image in place of its live camera. Version 6 uses its archived input and the shader pinned by the original snapshot, since version 6 does not include its own pinned shader. The viewer only runs that exact reviewed shader. Owners can change **Splat size**, save it as a new staging revision, and restore either the import or the new revision. The imported history remains intact.

Build the viewer module from the repository root before building the pilot.

```sh
node app/scripts/build-payload-pilot-renderer.mjs payload-pilot/public/pilot-renderer
```

Run `node app/scripts/smoke-payload-pilot.mjs <local-url> <codes.json>` to check rendered pixels in both imported snapshots and a saved edit. The test uses Chrome by default. Set `PAYLOAD_PILOT_WEBKIT=1` to use Playwright WebKit. The test keeps the new staging edit in history and restores the initially selected snapshot.

`scripts/import-archive.ts` reads an explicit private bundle, verifies expected media hashes, and runs only against a linked Figma staging tenant. `scripts/smoke-archive.mjs` checks saved graph equality, restore, history isolation, and media hashes. Keep the source export, asset copies, and access codes out of Git.

## Shader Studio staging

[Open Shader Studio](https://shader-studio-payload-pilot.pung.site/studio/) with your Figma or GitHub account. Private drafts, input media, version history, and plans belong to the verified account. **Publish** shares a snapshot. **Publish update** updates the same link after an edit or restore. Viewers can open published snapshots inside the Okta gate.

Set `STUDIO_ORIGIN` to the exact hosting origin and `STUDIO_SECRET` to a random 32-byte base64url value. Configure these in Figma Cloud project settings.

| Feature | Environment variables | Required OAuth setup |
| --- | --- | --- |
| Figma sign-in | `STUDIO_FIGMA_SIGNIN_OAUTH_CLIENT_ID`, `STUDIO_FIGMA_SIGNIN_OAUTH_CLIENT_SECRET` | `current_user:read`, `<origin>/figma/oauth/callback` |
| Figma shader library | `STUDIO_FIGMA_OAUTH_CLIENT_ID`, `STUDIO_FIGMA_OAUTH_CLIENT_SECRET` | `mcp:connect`, `<origin>/figma/oauth/callback` |
| GitHub sign-in | `STUDIO_GITHUB_CLIENT_ID`, `STUDIO_GITHUB_CLIENT_SECRET` | `read:user user:email`, `<origin>/github/oauth/callback` |

Build the editor and archive viewer from the repository root before building the service.

```sh
npm --prefix app run build:figma-cloud
node app/scripts/build-payload-pilot-renderer.mjs payload-pilot/public/pilot-renderer
```

Build and deploy from the linked Payload directory. Verify the staging project and OAuth settings before switching the hosted editor.

```sh
FIGMA_EXTRACT_SCHEDULES=true npm run build
npx payloadcms-figma upload-schema --infra-env staging
npx payloadcms-figma deploy --yes --skip-build --adapter nextjs --output .next --infra-env staging
```

The existing archive remains on `/imported/<id>` with its separate access codes. `STUDIO_LEGACY_EDITOR_ENABLED=true` is an optional compatibility setting for existing editor pilot records. New records use verified user accounts.

For the permanent Figma Cloud deployment, work through the [production cutover runbook](./CUTOVER.md).

## Import existing library data

Export only the authorized source owners and their media. Set `SHADER_STUDIO_SOURCE_DATABASE_SERVICE` to a private PostgreSQL connection service with read access to the source tables. Set `SHADER_STUDIO_SOURCE_STORAGE_URL` to the matching HTTPS storage origin and provide an authorized storage token through `SHADER_STUDIO_SOURCE_STORAGE_TOKEN`. The exporter runs in a read-only database transaction. It writes account aliases, documents, version checkpoints, plans, and content-addressed files to a private directory.

```sh
node scripts/migration/export-supabase.mjs <private-directory> <authorized-owner-uuid>
npx tsx scripts/migration/import-payload.ts <private-directory>
node --env-file=.env --import tsx scripts/migration/import-payload.ts <private-directory> --apply
```

The preflight checks the owner mapping, version IDs, dependencies, and media hashes. The importer preserves source IDs, profile handles, media paths, and version snapshots. After applying it checks the stored records and media metadata. Use `--verify` for a read-only check of the linked target. Re-export mismatched or missing dependencies before importing. Keep the export and credentials outside Git.

## Review media cleanup

The editor records cleanup requests for owner assets. Reuploading identical bytes to the same path cancels a pending request and reuses the stored object.

Run the read-only report with `FIGMA_INFRA_ENV=staging` and the linked staging `FIGMA_PROJECT_ID`.

```sh
npx tsx scripts/maintenance/plan-media-cleanup.ts
npx tsx scripts/maintenance/plan-media-cleanup.ts --json
```

The report counts all pending requests and identifies files with a request older than 24 hours and no references in active documents, retained checkpoints, or current published snapshots. It performs no deletions. Use `--json` to include candidate content keys and storage buckets.

Physical cleanup needs a maintenance window. Pause editor saves, publishes, restores, imports, and uploads. Drain in-flight requests and wait for outstanding direct-upload URLs to expire. Keep writes paused while recomputing the report, verifying each object, and deleting the approved candidates. Running a live report alone cannot guarantee those references stay unchanged.

## Media transport

The editor accepts assets up to 25 MiB. Larger files go through a private signed staging upload. For SVG, the temporary transfer uses an opaque content type. Finalization checks the owner, byte length, and SHA-256 digest, then saves a distinct SVG through Payload’s full native SVG validator. The browser never receives write permission for the final object. The server-to-storage copy uses a signed provider PUT, so the file body does not pass through the Lambda request envelope again.

Inline SVG responses use a sandboxed content security policy. Files above the inline limit are delivered from the separately hosted, signed S3 origin after the editor’s access checks. The app upload receipt expires after 30 minutes. Provider staging PUT URLs expire after one hour. Abandoned temporary provider objects are outside the canonical file catalog and require an S3 lifecycle rule or a supervised bucket cleanup.
