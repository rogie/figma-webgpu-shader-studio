# Shader Studio production cutover

Use a separate Figma Cloud project on production infrastructure. The pilot lives on staging infrastructure with an environment named `production`. Choose an organization-owned production project and confirm its stable HTTPS origin before creating the OAuth clients.

## Provision and deploy

Keep the production project employee-only. Create and publish a private Figma OAuth app for the workplace organization with `current_user:read`. Configure a separate production Figma MCP OAuth client with `mcp:connect`. Both redirect to `<production-origin>/figma/oauth/callback`. Register the GitHub callback at `<production-origin>/github/oauth/callback` if offering GitHub sign-in. Enter the credentials directly in the production project's Environment variables. Use the `STUDIO_` names in the [setup instructions](./README.md#shader-studio-staging), set `STUDIO_FIGMA_ENVIRONMENT=production`, set `STUDIO_ORIGIN` to the exact origin, and generate a new `STUDIO_SECRET` with Node.

```sh
node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))'
npx --yes @payloadcms/figma@1.0.0-beta.5 login --infra-env production
npx --yes --package=node@24.23.0 -- bash payload-pilot/scripts/deploy-release.sh \
  "$RELEASE_REF" "production/$PRODUCTION_PROJECT_ID/$PRODUCTION_ENVIRONMENT" --with-schema
```

Use a published commit SHA or release tag as `RELEASE_REF`. Omit `--with-schema` for releases with no collection schema change. Record the accepted deployment ID and verify its rollout before exposing traffic. Use Figma Cloud logs to check OAuth, saves, media requests, and renderer errors. Test as two authorized employees and a signed-out viewer. Confirm that the second employee cannot read the first employee's drafts, edit them, or use their OAuth connection. Check the published viewer and embed behavior against the employee-only access policy.

## Rehearse the migration

Inventory the authorized source owners, including any owners whose sign-in identifier or profile needs remediation. On the release branch, use the read-only Supabase export credentials documented in the [migration instructions](./README.md#import-existing-library-data). Export an authorized batch covering private and published shaders and compositions, historical media, thumbnails, and plans. Use the same batch for preflight, hosted staging import, and verification. Retain the source records for incomplete historical checkpoints and record which ones lack enough visual state to restore.

```sh
cd payload-pilot
node --import tsx scripts/migration/import-payload.ts "$EXPORT_DIR"

export FIGMA_INFRA_ENV=staging
export FIGMA_PROJECT_ID="$STAGING_PROJECT_ID"
export FIGMA_ENVIRONMENT_NAME="$STAGING_ENVIRONMENT"
staging_target="$FIGMA_INFRA_ENV/$FIGMA_PROJECT_ID/$FIGMA_ENVIRONMENT_NAME"
node --import tsx scripts/migration/import-payload.ts "$EXPORT_DIR" --apply --target "$staging_target"
node --import tsx scripts/migration/import-payload.ts "$EXPORT_DIR" --verify --target "$staging_target"
```

Compare owner, profile, document, version, and media totals with the source. Test an actual migrated owner sign-in, library query, editor save, restore, share, unshare, Figma library connect and publish, and media downloads including a thumbnail and large media. In the verification pass the imported records must still match the export, so run it before those editor writes. Record the elapsed export and import times for the cutover window. Rehearse the legacy Cloudflare redirect on a preview deployment and check old shader, composer, profile, and embed links.

## Switch traffic

1. Announce the write freeze, pause writes from every legacy application and integration, drain in-flight writes and direct uploads, then take the final database and storage backup. Produce the final migration bundle from that frozen source.
2. Import and verify on the production project using `FIGMA_INFRA_ENV=production`, its project ID, and its environment name. Run `--apply --target "production/$FIGMA_PROJECT_ID/$FIGMA_ENVIRONMENT_NAME"` and then `--verify` with the same identifier. The CLI uses its authenticated project lookup for production. Unset inherited Content API adapter variables from other environments. Keep the destination closed to general writes until the import and verification complete.
3. Verify migrated data in Chrome and save one clearly identified release fixture. Establish baseline logs and confirm the old app remains read-only. Publish the temporary redirect on the existing Cloudflare Pages project with its production branch and prior deployment ID recorded. Use the URLs printed by Cloudflare to verify both the old and new entry points.

   ```sh
   node payload-pilot/scripts/migration/build-legacy-redirect.mjs "$STUDIO_ORIGIN" "$REDIRECT_DIR"
   npx wrangler pages deploy "$REDIRECT_DIR" --project-name "$LEGACY_PAGES_PROJECT" --branch "$LEGACY_PRODUCTION_BRANCH"
   ```

   The old host serves `/browser-backup.html`. Download a backup there on each browser or profile that has local data. Restore it at `/studio/browser-backup.html` on production before opening the new editor. This transfers browser-only drafts, draft media, local plans, and chat history. API keys can be re-entered in Settings. Keep the backup files private.
4. Monitor sign-in, save/restore, shares, media errors, and reports from migrated users. During the rollback window, retain both datasets and the previous Cloudflare deployment. If rollback is required after production writes start, freeze the new app first and reconcile or export those writes before reopening the old app. After acceptance, rebuild the redirects with `--permanent` and retire the old Supabase application and credentials. Keep the legacy redirect and backup page available for existing URLs and browsers.
