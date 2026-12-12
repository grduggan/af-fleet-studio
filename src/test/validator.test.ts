import { describe, expect, it } from "vitest";
import { getSiteConfig } from "../worker/site-registry";
import { validateSiteBuild } from "../worker/validator";

const VALID_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>SquatchArt</title>
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <header><h1>SquatchArt</h1></header>
  <main><img src="/assets/holiday/hero.webp" alt="Pendant"></main>
  <footer>Contact art@squatchart.com</footer>
</body>
</html>`;

const VALID_CSS = `body { margin: 0; background: #fff; color: #171614; }`;

describe("validateSiteBuild (Art Director & Safety Gate)", () => {
  const squatchart = getSiteConfig("squatchart")!;

  it("passes clean valid HTML5 + CSS for squatchart.com", () => {
    const report = validateSiteBuild(VALID_HTML, VALID_CSS, squatchart);
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
  });

  it("rejects leaked links to protected unlisted /beetle route", () => {
    const leaked = VALID_HTML.replace(
      "<footer>",
      '<footer><a href="/beetle">VW Beetle</a>'
    );
    const report = validateSiteBuild(leaked, VALID_CSS, squatchart);
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.includes("/beetle"))).toBe(true);
  });

  it("rejects external script injection", () => {
    const injected = VALID_HTML.replace(
      "</body>",
      '<script src="https://evil.example/x.js"></script></body>'
    );
    const report = validateSiteBuild(injected, VALID_CSS, squatchart);
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.includes("external <script"))).toBe(true);
  });

  it("rejects unbalanced CSS braces", () => {
    const report = validateSiteBuild(VALID_HTML, "body { color: red; ", squatchart);
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.includes("unbalanced curly braces"))).toBe(true);
  });

  it("warns when img is missing alt attribute without blocking", () => {
    const missingAlt = VALID_HTML.replace('alt="Pendant"', "");
    const report = validateSiteBuild(missingAlt, VALID_CSS, squatchart);
    expect(report.ok).toBe(true);
    expect(report.warnings.some((w) => w.includes("alt attribute"))).toBe(true);
  });
});
