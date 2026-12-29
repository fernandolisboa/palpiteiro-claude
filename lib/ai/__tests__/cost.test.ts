import { describe, expect, it } from "vitest";

import { calculateCost, calculateJudgmentCost } from "@/lib/ai/cost";
import { MODEL_REGISTRY, type AIModel } from "@/lib/ai/models";

describe("calculateCost — preço lido do AIModel", () => {
  // SENTINELA anti-NaN (ADR 0027 #231): costUsd é numeric(10,6) NOT NULL — um modelo
  // SEM pricing no registry faria calculateCost devolver NaN e o INSERT falhar DEPOIS
  // de gastar. Trava: TODO id do registry produz custo FINITO e POSITIVO. Pega de
  // imediato uma entrada nova (ex.: o gpt-5-mini do #231) sem pricing.
  it("custo é finito e > 0 para TODO id do registry (guarda de NaN/pricing-ausente)", () => {
    for (const [id, model] of Object.entries(MODEL_REGISTRY)) {
      const cost = calculateCost({
        model,
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
      });
      expect(Number.isFinite(cost), `custo não-finito para ${id}`).toBe(true);
      expect(cost, `custo não-positivo para ${id}`).toBeGreaterThan(0);
    }
  });

  it("Opus 5.5: $4 in + $20 out per 1M → 24 for 1M+1M", () => {
    expect(
      calculateCost({
        model: MODEL_REGISTRY["claude-opus-5-5"],
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toBe(24);
  });

  it("busca na web (#701): US$ 0,01 por busca, somado aos tokens", () => {
    const tokens = {
      model: MODEL_REGISTRY["claude-haiku-5-5"],
      inputTokens: 10_000,
      outputTokens: 1_000,
    };
    expect(calculateCost({ ...tokens, webSearchRequests: 3 })).toBeCloseTo(
      calculateCost(tokens) + 0.03,
      10,
    );
  });

  it("Sonnet 5.5: $2 in + $10 out per 1M → 12 for 1M+1M", () => {
    expect(
      calculateCost({
        model: MODEL_REGISTRY["claude-sonnet-5-5"],
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toBe(12);
  });

  it("Opus e Sonnet 5.5 não têm tarifa de prompt longo: preço linear acima de 100K", () => {
    expect(MODEL_REGISTRY["claude-opus-5-5"].longPromptPricing).toBeUndefined();
    expect(MODEL_REGISTRY["claude-sonnet-5-5"].longPromptPricing).toBeUndefined();
    expect(
      calculateCost({
        model: MODEL_REGISTRY["claude-sonnet-5-5"],
        inputTokens: 200_000,
        outputTokens: 0,
      }),
    ).toBeCloseTo(0.4, 12); // 200K × $2/1M
  });
});

describe("calculateCost — modelo fora do registry", () => {
  // Uma versão adotada (PLAN-608) tem id arbitrário: o custo vem do preço do próprio
  // objeto, sem lookup no registry.
  const adopted: AIModel = {
    ...MODEL_REGISTRY["claude-haiku-5-5"],
    id: "claude-haiku-5-6",
    inputPricePerMTok: 1,
    outputPricePerMTok: 3,
    longPromptPricing: undefined,
    adopted: { priceEstimated: true, pinnedId: "claude-haiku-5-5" },
  };

  it("usa o preço do objeto, não o da conferida", () => {
    expect(
      calculateCost({ model: adopted, inputTokens: 1_000_000, outputTokens: 1_000_000 }),
    ).toBe(4);
  });

  it("tarifa de prompt longo do objeto também vale", () => {
    const withLong: AIModel = {
      ...adopted,
      longPromptPricing: {
        aboveInputTokens: 10,
        inputPricePerMTok: 10,
        outputPricePerMTok: 30,
      },
    };
    expect(
      calculateCost({ model: withLong, inputTokens: 1_000_000, outputTokens: 1_000_000 }),
    ).toBe(40);
  });
});

describe("calculateCost — Haiku 5.5 com tarifa de prompt longo", () => {
  it("input ≤ 100_000: tarifa baixa $0.10 in / $0.50 out", () => {
    expect(
      calculateCost({
        model: MODEL_REGISTRY["claude-haiku-5-5"],
        inputTokens: 50_000,
        outputTokens: 10_000,
      }),
    ).toBeCloseTo((50_000 * 0.1 + 10_000 * 0.5) / 1_000_000, 12); // 0.01
  });

  it("fronteira exata 100_000 fica na tarifa baixa", () => {
    expect(
      calculateCost({
        model: MODEL_REGISTRY["claude-haiku-5-5"],
        inputTokens: 100_000,
        outputTokens: 10_000,
      }),
    ).toBeCloseTo((100_000 * 0.1 + 10_000 * 0.5) / 1_000_000, 12); // 0.015
  });

  it("input > 100_000: a chamada INTEIRA (input e output) vai pra $0.50 / $2.50", () => {
    expect(
      calculateCost({
        model: MODEL_REGISTRY["claude-haiku-5-5"],
        inputTokens: 100_001,
        outputTokens: 10_000,
      }),
    ).toBeCloseTo((100_001 * 0.5 + 10_000 * 2.5) / 1_000_000, 12); // ≈0.0750005
    expect(
      calculateCost({
        model: MODEL_REGISTRY["claude-haiku-5-5"],
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toBe(3); // 0.5 + 2.5, não 0.1 + 0.5
  });

  it("o output sozinho não dispara a tarifa alta (o limite é só de input)", () => {
    expect(
      calculateCost({
        model: MODEL_REGISTRY["claude-haiku-5-5"],
        inputTokens: 1_000,
        outputTokens: 500_000,
      }),
    ).toBeCloseTo((1_000 * 0.1 + 500_000 * 0.5) / 1_000_000, 12);
  });
});

describe("calculateCost — prompt caching (ADR 0071)", () => {
  const sonnet = MODEL_REGISTRY["claude-sonnet-5-5"];
  const haiku = MODEL_REGISTRY["claude-haiku-5-5"];

  it("multiplicador de leitura por modelo: 0,05 Opus/Sonnet 5.5, 0,1 Haiku 5.5", () => {
    expect(MODEL_REGISTRY["claude-opus-5-5"].cacheReadMultiplier).toBe(0.05);
    expect(sonnet.cacheReadMultiplier).toBe(0.05);
    expect(haiku.cacheReadMultiplier).toBe(0.1);
  });

  it("sem campos de cache: o custo de antes (tudo a preço cheio)", () => {
    expect(
      calculateCost({ model: sonnet, inputTokens: 3000, outputTokens: 500 }),
    ).toBeCloseTo((3000 * 2 + 500 * 10) / 1_000_000, 12);
  });

  it("escrita: a parte escrita sai a 1,25×, o resto a preço cheio", () => {
    // 3000 de prompt, 2000 escritos no cache: 1000×$2 + 2000×$2,50 + 500×$10.
    expect(
      calculateCost({
        model: sonnet,
        inputTokens: 3000,
        outputTokens: 500,
        cacheCreationInputTokens: 2000,
      }),
    ).toBeCloseTo((1000 * 2 + 2000 * 2.5 + 500 * 10) / 1_000_000, 12);
  });

  it("leitura: a parte lida sai a 0,05× no Sonnet 5.5 ($0,10/1M)", () => {
    expect(
      calculateCost({
        model: sonnet,
        inputTokens: 3000,
        outputTokens: 500,
        cacheReadInputTokens: 2000,
      }),
    ).toBeCloseTo((1000 * 2 + 2000 * 0.1 + 500 * 10) / 1_000_000, 12);
  });

  it("leitura no Haiku 5.5 sai a 0,1× ($0,01/1M)", () => {
    expect(
      calculateCost({
        model: haiku,
        inputTokens: 3000,
        outputTokens: 0,
        cacheReadInputTokens: 2000,
      }),
    ).toBeCloseTo((1000 * 0.1 + 2000 * 0.01) / 1_000_000, 12);
  });

  it("tarifa de prompt longo: o limite vale pelo total e o cache usa a tarifa alta", () => {
    // 150K de prompt (100K lidos do cache): acima de 100K → $0,50 base.
    expect(
      calculateCost({
        model: haiku,
        inputTokens: 150_000,
        outputTokens: 0,
        cacheReadInputTokens: 100_000,
      }),
    ).toBeCloseTo((50_000 * 0.5 + 100_000 * 0.05) / 1_000_000, 12);
  });

  it("versão adotada herda o multiplicador da conferida", () => {
    const adopted: AIModel = {
      ...sonnet,
      id: "claude-sonnet-5-6",
      inputPricePerMTok: 4,
      adopted: { priceEstimated: false, pinnedId: "claude-sonnet-5-5" },
    };
    expect(
      calculateCost({
        model: adopted,
        inputTokens: 1_000_000,
        outputTokens: 0,
        cacheReadInputTokens: 1_000_000,
      }),
    ).toBeCloseTo(4 * 0.05, 12);
  });

  it("campos de cache maiores que o total não geram custo negativo", () => {
    expect(
      calculateCost({
        model: sonnet,
        inputTokens: 100,
        outputTokens: 0,
        cacheReadInputTokens: 500,
      }),
    ).toBeGreaterThanOrEqual(0);
  });
});

describe("calculateJudgmentCost — JEV (ADR 0041)", () => {
  it("US$ 0,042 por 1M de tokens de input; output grátis", () => {
    expect(calculateJudgmentCost(1_000_000)).toBeCloseTo(0.042, 12);
    expect(calculateJudgmentCost(2_000)).toBeCloseTo(0.000084, 12);
    expect(calculateJudgmentCost(0)).toBe(0);
  });
});
