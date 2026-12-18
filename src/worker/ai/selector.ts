import type { AiEngine } from "./engine";
import { GeminiAiEngine } from "./gemini";
import { OllamaLocalEngine } from "./ollama";

export type AiProviderKind = "gemini" | "ollama";

export interface AiEngineEnv {
  AI_PROVIDER?: string;
  OLLAMA_BASE_URL?: string;
  OLLAMA_MODEL?: string;
  GEMINI_API_KEY?: string;
}

/**
 * Resolves the active AI provider from Worker env/config.
 * Defaults safely to "gemini" when unset in edge production.
 */
export function resolveAiProvider(env: AiEngineEnv): AiProviderKind {
  const explicit = env.AI_PROVIDER?.trim().toLowerCase();
  if (explicit === "ollama") return "ollama";
  if (explicit === "gemini") return "gemini";
  if (explicit) {
    throw new Error(
      `Unsupported AI_PROVIDER "${env.AI_PROVIDER}". Expected "gemini" or "ollama".`
    );
  }
  if (env.OLLAMA_BASE_URL?.trim()) {
    return "ollama";
  }
  return "gemini";
}

export function isAiConfigured(env: AiEngineEnv): boolean {
  try {
    const provider = resolveAiProvider(env);
    if (provider === "ollama") {
      return true;
    }
    return Boolean(env.GEMINI_API_KEY?.trim());
  } catch {
    return false;
  }
}

export function createAiEngine(env: AiEngineEnv): AiEngine {
  const provider = resolveAiProvider(env);
  if (provider === "ollama") {
    return new OllamaLocalEngine({
      baseUrl: env.OLLAMA_BASE_URL,
      model: env.OLLAMA_MODEL,
    });
  }

  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured yet on this Cloudflare Worker. Add it via Cloudflare Secrets (wrangler secret put GEMINI_API_KEY) to enable Lumi."
    );
  }
  return new GeminiAiEngine(apiKey);
}
