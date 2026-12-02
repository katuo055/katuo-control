# Katuo Control V2 release checklist

This branch stages the V2 dashboard and database schema **without changing production**.

## Release sequence
1. Export/backup Cloudflare D1 and FadeHost /data before upgrading.
2. Apply `cloudflare/migrations/0002_management.sql` using D1 Console (once; idempotent).
3. Deploy the matching V2 Cloudflare Worker and verify authenticated V2 API routes.
4. Deploy the matching V2 FadeHost bot; verify `Cloud sync guild=` in logs and new jobs being processed.
5. Merge this branch to `main`. GitHub Pages publishes the new website automatically.

Do **not** merge the frontend before the API has the new routes. Existing XP, badge, moderation and Discord OAuth tables must be preserved.

### Automatic deployment integration
- GitHub Pages: already publishes the root of `main`.
- Cloudflare: Workers & Pages → existing `katuo-control-api` → Settings → Builds → Connect GitHub. Store Worker source and Wrangler configuration in a matching Worker subdirectory first. Preserve all secrets/bindings; ensure Worker name and D1 binding are correct.
- FadeHost: Bot → Deploys → Auto-deploy on push → Connect GitHub to the *bot code repository*. Preserve environment variables, /data and backup settings. **Do not point FadeHost at the site-only repository.**
- GitHub permissions grant repository edits only; they do **not** automatically authorize Cloudflare or FadeHost.

## Safety
No Discord token, Cloudflare API token, session secret, D1 database contents, or SQLite database should be committed to this public repository.
