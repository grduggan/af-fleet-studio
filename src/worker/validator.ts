import type { SiteConfig, ValidationReport } from "../shared/types";

const MAX_HTML_BYTES = 512_000;
const MAX_CSS_BYTES = 256_000;

/**
 * Deterministic post-build safety & Art Director guardrail validator.
 * Runs at zero token cost before any AI-generated revision is saved or rendered.
 */
export function validateSiteBuild(
  html: string,
  css: string,
  site: SiteConfig
): ValidationReport {
  const errors: string[] = [];
  const warnings: string[] = [];

  const trimmedHtml = html.trim();
  const trimmedCss = css.trim();

  if (!trimmedHtml) {
    errors.push("Generated HTML is empty.");
  }
  if (!trimmedCss) {
    errors.push("Generated CSS is empty.");
  }

  if (new TextEncoder().encode(trimmedHtml).length > MAX_HTML_BYTES) {
    errors.push(`HTML exceeds ${MAX_HTML_BYTES} byte safety ceiling.`);
  }
  if (new TextEncoder().encode(trimmedCss).length > MAX_CSS_BYTES) {
    errors.push(`CSS exceeds ${MAX_CSS_BYTES} byte safety ceiling.`);
  }

  // Structural HTML5 integrity checks
  if (!/<!doctype\s+html>/i.test(trimmedHtml)) {
    errors.push("Missing <!DOCTYPE html> declaration.");
  }
  if (!/<html[\s>]/i.test(trimmedHtml) || !/<\/html>/i.test(trimmedHtml)) {
    errors.push("Missing balanced <html>...</html> tags.");
  }
  if (!/<head[\s>]/i.test(trimmedHtml) || !/<\/head>/i.test(trimmedHtml)) {
    errors.push("Missing balanced <head>...</head> tags.");
  }
  if (!/<body[\s>]/i.test(trimmedHtml) || !/<\/body>/i.test(trimmedHtml)) {
    errors.push("Missing balanced <body>...</body> tags.");
  }
  if (!/<meta[^>]+name=["']viewport["']/i.test(trimmedHtml)) {
    errors.push("Missing mobile <meta name=\"viewport\"> tag.");
  }
  if (!/href=["'](?:\.\/|\/)?styles\.css(?:\?[^"']*)?["']/i.test(trimmedHtml)) {
    errors.push("HTML no longer links to styles.css.");
  }

  // Security hygiene: disallow external injected script URLs or dangerous eval constructs
  const externalScriptMatches = trimmedHtml.match(/<script[^>]+src=["']https?:\/\//gi);
  if (externalScriptMatches && externalScriptMatches.length > 0) {
    errors.push("Blocked unapproved external <script src=\"http...\"> injection.");
  }
  if (/\b(?:eval\s*\(|new\s+Function\s*\()/i.test(trimmedHtml)) {
    errors.push("Blocked unsafe dynamic code execution in inline script.");
  }

  // Protected route hygiene (e.g., never leak /beetle links onto squatchart.com root)
  for (const protectedRoute of site.brandGuide.protectedRoutes) {
    const escaped = protectedRoute.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const leakPattern = new RegExp(`href=["'][^"']*${escaped}`, "i");
    if (leakPattern.test(trimmedHtml)) {
      errors.push(
        `Protected unlisted route "${protectedRoute}" must never be linked from the main site.`
      );
    }
  }

  // Balanced braces quick check on CSS
  let braceDepth = 0;
  for (const ch of trimmedCss) {
    if (ch === "{") braceDepth += 1;
    else if (ch === "}") braceDepth -= 1;
    if (braceDepth < 0) break;
  }
  if (braceDepth !== 0) {
    errors.push("CSS contains unbalanced curly braces ({ / }).");
  }

  // Soft Art Director warnings (non-blocking, surfaced to user)
  if (/<img(?![^>]*\balt=)[^>]*>/i.test(trimmedHtml)) {
    warnings.push("One or more <img> elements are missing an alt attribute.");
  }
  if (!/<header[\s>]/i.test(trimmedHtml) || !/<footer[\s>]/i.test(trimmedHtml)) {
    warnings.push("Header or footer landmark is missing — verify page framing.");
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
  };
}
