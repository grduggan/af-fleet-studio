# Contributing to Fleet Studio

Thank you for contributing to `af-fleet-studio`! This project is a Cloudflare Workers + Durable Objects + React workbench for inspecting, staging, validating, and approving static web fleet updates.

## Local Development

```bash
npm install
npm run dev        # Starts local Vite dev server
npm test           # Runs Vitest unit tests
npx tsc --noEmit   # TypeScript type-check
npm run build      # Builds production client bundle
```

## Pull Request Checklist

1. **No Secrets or Personal Data:** Never commit `.dev.vars`, `.env*`, API tokens, email addresses, or hardcoded local filesystem paths.
2. **Environment-Driven URLs:** Use `process.env.*` / `FLEET_STUDIO_URL` for deployment origins instead of hardcoding personal domains in scripts.
3. **Keep Tests Green:** Verify `npm test`, `npx tsc --noEmit`, and `npm run build` pass before opening a PR.
4. **Focused Diffs:** Keep PRs small and scoped to one feature, validator rule, or documentation improvement.

## Reporting Issues

Open a GitHub issue with reproduction steps and expected vs. actual validation or UI behavior.
