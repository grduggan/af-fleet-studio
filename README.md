# FleetStudio (`af-fleet-studio`)

> Multi-agent & edge site fleet studio for orchestrating autonomous web deployments and runtime diagnostics on Cloudflare Workers.

![FleetStudio Preview](docs/preview.png)

## Live Demo

- **Cloudflare Workers:** https://af-fleet-studio.unclesquatch.workers.dev

## Architecture & Highlights

- **Stateful Durable Objects (`SiteStudioDO`)** backed by SQLite storage for conversational site editing sessions and rollback snapshots.
- **Hard Spend Caps** enforced server-side (`MAX_SESSION_USD=$0.50`, `MAX_DAILY_USD=$2.00`).
- **Cloudflare Access / Token Gate** keeping production edits protected behind fail-closed auth.
- **Zero-Cold-Start Static Assets** paired with Worker-first API and preview routing (`/api/*`, `/preview/*`).

## Local Development

```bash
npm install
npm run dev
npm test
npm run build
```

## License

MIT — © Greg Duggan
