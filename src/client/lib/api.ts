import type {
  AiModelTier,
  BatchItem,
  SiteConfig,
  StudioStateResponse,
} from "../../shared/types";
import { API_BASE_URL } from "./platform";

export interface HealthResponse {
  ok: boolean;
  app: string;
  aiConfigured: boolean;
  authMode: "cloudflare-access" | "passcode" | "open-dev";
  authenticated: boolean;
  userLabel: string;
  defaultModel: AiModelTier;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${API_BASE_URL}${path}`;
  const res = await fetch(url, {
    credentials: "include",
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });

  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  getHealth(): Promise<HealthResponse> {
    return apiFetch<HealthResponse>("/api/health");
  },

  login(passcode: string): Promise<{ ok: boolean }> {
    return apiFetch<{ ok: boolean }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ passcode }),
    });
  },

  logout(): Promise<{ ok: boolean }> {
    return apiFetch<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
  },

  listSites(): Promise<{ sites: SiteConfig[] }> {
    return apiFetch<{ sites: SiteConfig[] }>("/api/sites");
  },

  getSiteState(slug: string): Promise<StudioStateResponse> {
    return apiFetch<StudioStateResponse>(`/api/sites/${encodeURIComponent(slug)}`);
  },

  syncFromLive(slug: string): Promise<{ ok: boolean }> {
    return apiFetch<{ ok: boolean }>(`/api/sites/${encodeURIComponent(slug)}/sync`, {
      method: "POST",
    });
  },

  sendChat(
    slug: string,
    message: string,
    model: AiModelTier
  ): Promise<Partial<StudioStateResponse>> {
    return apiFetch<Partial<StudioStateResponse>>(
      `/api/sites/${encodeURIComponent(slug)}/chat`,
      {
        method: "POST",
        body: JSON.stringify({ message, model }),
      }
    );
  },

  updateBatch(slug: string, batch: BatchItem[]): Promise<{ ok: boolean; batch: BatchItem[] }> {
    return apiFetch<{ ok: boolean; batch: BatchItem[] }>(
      `/api/sites/${encodeURIComponent(slug)}/batch`,
      {
        method: "PUT",
        body: JSON.stringify({ batch }),
      }
    );
  },

  buildPreview(slug: string, model: AiModelTier): Promise<Partial<StudioStateResponse>> {
    return apiFetch<Partial<StudioStateResponse>>(
      `/api/sites/${encodeURIComponent(slug)}/build`,
      {
        method: "POST",
        body: JSON.stringify({ model }),
      }
    );
  },

  activateRevision(
    slug: string,
    revisionId: number
  ): Promise<Partial<StudioStateResponse>> {
    return apiFetch<Partial<StudioStateResponse>>(
      `/api/sites/${encodeURIComponent(slug)}/activate`,
      {
        method: "POST",
        body: JSON.stringify({ revisionId }),
      }
    );
  },

  approveRevision(
    slug: string,
    revisionId?: number
  ): Promise<Partial<StudioStateResponse>> {
    return apiFetch<Partial<StudioStateResponse>>(
      `/api/sites/${encodeURIComponent(slug)}/approve`,
      {
        method: "POST",
        body: JSON.stringify(revisionId !== undefined ? { revisionId } : {}),
      }
    );
  },

  resetSession(slug: string): Promise<Partial<StudioStateResponse>> {
    return apiFetch<Partial<StudioStateResponse>>(
      `/api/sites/${encodeURIComponent(slug)}/reset`,
      {
        method: "POST",
      }
    );
  },
};
