#!/usr/bin/env node
/**
 * Pulls an approved revision from FleetStudio back into FACTORIES/web-fleet/src/sites/<slug>/public/
 * for Hard Gate #2 live Cloudflare production verification and Git commit.
 *
 * Usage:
 *   FLEET_STUDIO_URL="https://af-fleet-studio.unclesquatch.workers.dev" \
 *   FLEET_ACCESS_CODE="..." \
 *   node scripts/pull_approved.mjs squatchart
 */
import fs from "node:fs";
import path from "node:path";

const slug = process.argv[2] || "squatchart";
const studioUrl = (process.env.FLEET_STUDIO_URL || "https://af-fleet-studio.unclesquatch.workers.dev").replace(
  /\/+$/,
  ""
);
const accessCode = process.env.FLEET_ACCESS_CODE || "";
const targetDir = path.resolve(
  import.meta.dirname,
  "../../../../../web-fleet/src/sites",
  slug,
  "public"
);

if (!fs.existsSync(targetDir)) {
  console.error(`[FAIL] Target web-fleet directory not found: ${targetDir}`);
  process.exit(1);
}

const headers = {};
if (accessCode) {
  headers.Authorization = `Bearer ${accessCode}`;
}

const res = await fetch(`${studioUrl}/api/sites/${encodeURIComponent(slug)}/export`, {
  headers,
});

if (!res.ok) {
  console.error(`[FAIL] Export failed with HTTP ${res.status}: ${await res.text()}`);
  process.exit(1);
}

const payload = await res.json();
if (!payload.approvedForPublish) {
  console.error(
    `[BLOCKED:HARD_GATE_2] Active revision #${payload.revisionId} for ${slug} is NOT marked Approved for Live Publish yet.`
  );
  process.exit(2);
}

fs.writeFileSync(path.join(targetDir, "index.html"), payload.files["index.html"], "utf8");
fs.writeFileSync(path.join(targetDir, "styles.css"), payload.files["styles.css"], "utf8");

console.log(
  `[OK] Synced approved revision #${payload.revisionId} (${payload.domain}) into ${targetDir}`
);
