/**
 * Capacitor-ready platform abstraction bridge (ADR: app-store-mobile-readiness).
 * In browser/PWA mode uses Web APIs; when wrapped in Capacitor for iOS/Android,
 * native Haptics, Browser, and Preferences plugins drop in here with zero UI rewrite.
 */
export const API_BASE_URL: string =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, "") ?? "";

export function triggerHaptic(style: "light" | "medium" = "light"): void {
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    navigator.vibrate(style === "medium" ? 18 : 10);
  }
}

export function saveDraftLocally(siteSlug: string, text: string): void {
  try {
    localStorage.setItem(`fs_draft_${siteSlug}`, text);
  } catch {
    // Ignore private-mode storage quota errors
  }
}

export function loadDraftLocally(siteSlug: string): string {
  try {
    return localStorage.getItem(`fs_draft_${siteSlug}`) ?? "";
  } catch {
    return "";
  }
}

export function openExternalPreview(relativeUrl: string): void {
  const fullUrl = API_BASE_URL ? `${API_BASE_URL}${relativeUrl}` : relativeUrl;
  window.open(fullUrl, "_blank", "noopener,noreferrer");
}
