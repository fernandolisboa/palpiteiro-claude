import { describe, expect, it } from "vitest";

import { analysisUnitsFor } from "@/lib/ai/analysis-units";

const markets = (...keys: string[]) => keys.map((key) => ({ key }));
const USER = markets("over_under", "btts", "double_chance", "match_result");
const ADMIN = markets(
  "over_under",
  "anytime_scorer",
  "assist",
  "btts",
  "correct_score",
  "double_chance",
  "match_result",
);
const base = { league: "brasileirao_a", extraLines: false } as const;

// A conta que a tela anuncia é a mesma que cobra (#701).
describe("analysisUnitsFor", () => {
  it("code_jev: os mercados decididos em código somam 1 unidade", () => {
    expect(analysisUnitsFor({ ...base, markets: USER, engine: "code_jev" })).toBe(1);
    expect(
      analysisUnitsFor({ ...base, markets: USER, engine: "code_jev", extraLines: true }),
    ).toBe(1);
  });

  it("code_jev: placar exato, artilheiro e assistência (admin) somam 1 cada", () => {
    expect(analysisUnitsFor({ ...base, markets: ADMIN, engine: "code_jev" })).toBe(4);
  });

  it("llm: 1 por mercado", () => {
    expect(analysisUnitsFor({ ...base, markets: USER, engine: "llm" })).toBe(4);
  });
});
