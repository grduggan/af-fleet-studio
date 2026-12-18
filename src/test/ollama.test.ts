import { describe, expect, it, vi } from "vitest";
import { GeminiAiEngine } from "../worker/ai/gemini";
import {
  DEFAULT_OLLAMA_BASE_URL,
  DEFAULT_OLLAMA_MODEL,
  OllamaLocalEngine,
} from "../worker/ai/ollama";
import { createAiEngine, isAiConfigured, resolveAiProvider } from "../worker/ai/selector";
import { getSiteConfig } from "../worker/site-registry";

const SITE = getSiteConfig("squatchart")!;

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("OllamaLocalEngine", () => {
  it("executes intakeTurn against /v1/chat/completions with qwen2.5:3b-instruct and temperature 0.1", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      mockJsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                reply: "Great idea — I added a hero subtitle update to your Change Batch.",
                followUpQuestions: ["Should the subtitle stay under 12 words?"],
                artDirectorNotes: ["Keeping warm espresso contrast intact."],
                updatedBatch: [
                  {
                    id: "item-1",
                    title: "Update hero subtitle",
                    detail: "Shorten hero subtitle for 390px mobile clarity",
                    area: "copy",
                  },
                ],
                readyToBuild: true,
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 420, completion_tokens: 85 },
      })
    );

    const engine = new OllamaLocalEngine({ fetchImpl: fetchMock });
    const result = await engine.intakeTurn({
      site: SITE,
      currentHtml: "<html><head></head><body><h1>SquatchArt</h1></body></html>",
      currentCss: "body { color: #4C2E16; }",
      history: [],
      currentBatch: [],
      userMessage: "Tighten the hero subtitle for mobile.",
      model: "gemini-2.5-flash",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${DEFAULT_OLLAMA_BASE_URL}/v1/chat/completions`);
    const sent = JSON.parse(String(init?.body));
    expect(sent.model).toBe(DEFAULT_OLLAMA_MODEL);
    expect(sent.temperature).toBe(0.1);
    expect(sent.response_format).toEqual({ type: "json_object" });

    expect(result.costUsd).toBe(0);
    expect(result.model).toBe("gemini-2.5-flash");
    expect(result.usage).toEqual({ inputTokens: 420, outputTokens: 85 });
    expect(result.data.readyToBuild).toBe(true);
    expect(result.data.updatedBatch).toHaveLength(1);
    expect(result.data.updatedBatch[0].area).toBe("copy");
  });

  it("executes buildBatch and returns validated html, css, and zero cost", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      mockJsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: "Updated hero subtitle copy.",
                artDirectorSignoff: "Mobile 390px spacing verified.",
                html: '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css"></head><body><main><h1>SquatchArt</h1><p>Handcrafted woodwork.</p></main></body></html>',
                css: "body { margin: 0; color: #4C2E16; }",
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 600, completion_tokens: 180 },
      })
    );

    const engine = new OllamaLocalEngine({
      baseUrl: "http://127.0.0.1:11434/",
      fetchImpl: fetchMock,
    });
    const result = await engine.buildBatch({
      site: SITE,
      currentHtml: "<html><head></head><body><h1>SquatchArt</h1></body></html>",
      currentCss: "body { color: #4C2E16; }",
      batch: [
        {
          id: "item-1",
          title: "Update hero subtitle",
          detail: "Use 'Handcrafted woodwork.'",
          area: "copy",
        },
      ],
      history: [],
      model: "gemini-2.5-flash",
    });

    expect(result.costUsd).toBe(0);
    expect(result.usage).toEqual({ inputTokens: 600, outputTokens: 180 });
    expect(result.data.summary).toBe("Updated hero subtitle copy.");
    expect(result.data.artDirectorSignoff).toBe("Mobile 390px spacing verified.");
    expect(result.data.html).toContain("Handcrafted woodwork.");
    expect(result.data.css).toContain("#4C2E16");
  });

  it("fails closed on HTTP error, malformed JSON, and missing required fields", async () => {
    const httpFail = new OllamaLocalEngine({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        mockJsonResponse({ error: { message: "model not found" } }, 404)
      ),
    });
    await expect(
      httpFail.intakeTurn({
        site: SITE,
        currentHtml: "<html></html>",
        currentCss: "",
        history: [],
        currentBatch: [],
        userMessage: "Hello",
        model: "gemini-2.5-flash",
      })
    ).rejects.toThrow("Ollama API error: model not found");

    const badJson = new OllamaLocalEngine({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        mockJsonResponse({ choices: [{ message: { content: "{not-json" } }] })
      ),
    });
    await expect(
      badJson.intakeTurn({
        site: SITE,
        currentHtml: "<html></html>",
        currentCss: "",
        history: [],
        currentBatch: [],
        userMessage: "Hello",
        model: "gemini-2.5-flash",
      })
    ).rejects.toThrow("Ollama returned malformed JSON payload.");

    const missingHtml = new OllamaLocalEngine({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { content: JSON.stringify({ summary: "ok", css: "body{}" }) } }],
        })
      ),
    });
    await expect(
      missingHtml.buildBatch({
        site: SITE,
        currentHtml: "<html></html>",
        currentCss: "",
        batch: [{ id: "1", title: "Test", detail: "Test", area: "copy" }],
        history: [],
        model: "gemini-2.5-flash",
      })
    ).rejects.toThrow("Ollama build response missing required 'html' or 'css' field.");
  });
});

describe("AI Engine selector", () => {
  it("defaults safely to Gemini when AI_PROVIDER and OLLAMA_BASE_URL are unset", () => {
    expect(resolveAiProvider({})).toBe("gemini");
    expect(isAiConfigured({})).toBe(false);
    expect(() => createAiEngine({})).toThrow("GEMINI_API_KEY is not configured");

    const engine = createAiEngine({ GEMINI_API_KEY: "test-key" });
    expect(engine).toBeInstanceOf(GeminiAiEngine);
    expect(isAiConfigured({ GEMINI_API_KEY: "test-key" })).toBe(true);
  });

  it("selects OllamaLocalEngine when AI_PROVIDER=ollama or OLLAMA_BASE_URL is set", () => {
    expect(resolveAiProvider({ AI_PROVIDER: "ollama" })).toBe("ollama");
    expect(isAiConfigured({ AI_PROVIDER: "ollama" })).toBe(true);
    expect(createAiEngine({ AI_PROVIDER: "ollama" })).toBeInstanceOf(OllamaLocalEngine);

    expect(resolveAiProvider({ OLLAMA_BASE_URL: "http://127.0.0.1:11434" })).toBe("ollama");
    expect(createAiEngine({ OLLAMA_BASE_URL: "http://127.0.0.1:11434" })).toBeInstanceOf(
      OllamaLocalEngine
    );
  });

  it("fails closed on unsupported AI_PROVIDER", () => {
    expect(() => resolveAiProvider({ AI_PROVIDER: "unknown-llm" })).toThrow(
      'Unsupported AI_PROVIDER "unknown-llm"'
    );
    expect(isAiConfigured({ AI_PROVIDER: "unknown-llm" })).toBe(false);
  });
});
