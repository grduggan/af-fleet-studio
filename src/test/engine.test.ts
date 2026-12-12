import { describe, expect, it } from "vitest";
import {
  buildBatchBuilderSystemPrompt,
  buildIntakeSystemPrompt,
  estimateCostUsd,
} from "../worker/ai/engine";
import { getSiteConfig } from "../worker/site-registry";

describe("AI Engine pricing & Art Director prompts", () => {
  it("calculates Gemini 2.5 Flash token costs accurately", () => {
    // 14k input @ $0.30/1M = $0.0042; 2k output @ $2.50/1M = $0.005 -> $0.0092
    const cost = estimateCostUsd("gemini-2.5-flash", {
      inputTokens: 14_000,
      outputTokens: 2_000,
    });
    expect(cost).toBeCloseTo(0.0092, 5);
  });

  it("calculates Gemini 2.5 Pro token costs accurately", () => {
    // 20k input @ $1.25/1M = $0.025; 10k output @ $10.00/1M = $0.10 -> $0.125
    const cost = estimateCostUsd("gemini-2.5-pro", {
      inputTokens: 20_000,
      outputTokens: 10_000,
    });
    expect(cost).toBeCloseTo(0.125, 5);
  });

  it("embeds SquatchArt Art Director guardrails and protected /beetle rule", () => {
    const site = getSiteConfig("squatchart")!;
    const intakePrompt = buildIntakeSystemPrompt(site);
    const buildPrompt = buildBatchBuilderSystemPrompt(site);

    expect(intakePrompt).toContain("Senior Art Director & Graphic Designer");
    expect(intakePrompt).toContain("/beetle");
    expect(intakePrompt).toContain("#4C2E16");
    expect(buildPrompt).toContain("/beetle");
    expect(buildPrompt).toContain("Art Director");
  });
});
