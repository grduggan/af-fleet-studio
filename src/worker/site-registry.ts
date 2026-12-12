import type { SiteConfig } from "../shared/types";

/**
 * Duplicable site registry for all Cloudflare web-fleet properties.
 * Adding another domain from the 16-domain constellation is a single entry here.
 */
export const SITE_REGISTRY: readonly SiteConfig[] = [
  {
    slug: "squatchart",
    title: "SquatchArt",
    domain: "squatchart.com",
    liveOrigin: "https://squatchart.com",
    workerName: "wf-squatchart",
    description:
      "North Idaho hand-carved wood & Priest Lake stone pendants by Greg Duggan (~ Artist). Pure retail showcase.",
    brandGuide: {
      brandName: "SquatchArt",
      tagline: "Original Art · North Idaho",
      voice:
        "Warm, authentic, pure retail studio voice by Greg Duggan (~ Artist). Zero wholesale pitches, zero corporate jargon, zero hype.",
      palette: {
        espressoHeader: "#2d1a0c",
        woodBrownBand: "#4C2E16",
        pureWhiteBand: "#ffffff",
        warmIvoryAccent: "#f8f4ee",
        studioFooterDark: "#171614",
        warmGoldAccent: "#c8a45c",
      },
      typography: [
        "Cormorant Garamond (editorial serif headings)",
        "Lexend (clean readable body)",
        "Great Vibes (subtle holiday/artisan script accent)",
        "JetBrains Mono (fine metadata kickers)",
      ],
      protectedRoutes: ["/beetle", "/beetle/"],
      artDirectorRules: [
        "Preserve strict alternating light/dark band rhythm (never collide two same-color full-bleed bands).",
        "Never squash, distort, or crop the Squatch brand mark silhouettes or wordmark W1.",
        "Keep pure retail framing — never leak wholesale pricing or consignment terms onto the public storefront.",
        "Never add links to /beetle on the homepage; /beetle is strictly unlisted noindex.",
        "Keep every image crisp (height: auto, proper aspect ratio) and mobile-safe at 390px width with zero horizontal overflow.",
        "Preserve the existing /assets/* media paths unless ME explicitly provides a new verified asset path.",
      ],
    },
  },
  {
    slug: "ynmt",
    title: "YNMT",
    domain: "ynmt.org",
    liveOrigin: "https://ynmt.org",
    workerName: "wf-ynmt",
    description: "YNMT community & studio portal hosted on Cloudflare Workers Static Assets.",
    brandGuide: {
      brandName: "YNMT",
      tagline: "Community & Studio Portal",
      voice: "Clear, grounded, welcoming, human-first tone.",
      palette: {
        primaryDark: "#161616",
        surfaceLight: "#ffffff",
        accent: "#3b82f6",
      },
      typography: ["System editorial pairing with crisp contrast"],
      protectedRoutes: [],
      artDirectorRules: [
        "Preserve clean visual hierarchy, generous whitespace, and WCAG AA contrast.",
        "Keep mobile layout 100% responsive with zero horizontal overflow at 390px.",
        "Never break existing navigation anchors or media asset URLs.",
      ],
    },
  },
];

export function listSites(): readonly SiteConfig[] {
  return SITE_REGISTRY;
}

export function getSiteConfig(slug: string): SiteConfig | undefined {
  return SITE_REGISTRY.find((site) => site.slug === slug);
}
