import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ai/engine/analysis-engine-flag", () => ({ readAnalysisEngine: vi.fn() }));
vi.mock("@/lib/db/queries/ai-config", () => ({ getEnableOverUnderExtraLines: vi.fn() }));
vi.mock("@/lib/db/queries/market-catalog", () => ({
  marketsForAudience: vi.fn(),
  marketsForLeague: (list: unknown[]) => list,
}));

import { readAnalysisEngine } from "@/lib/ai/engine/analysis-engine-flag";
import { getEnableOverUnderExtraLines } from "@/lib/db/queries/ai-config";
import { marketsForAudience } from "@/lib/db/queries/market-catalog";
import { loadAnalysisUnits } from "@/lib/server/analysis-units";

const USER = ["over_under", "match_result", "btts"].map((key) => ({ key, label: key }));
const ADMIN = [...USER, { key: "correct_score", label: "Placar exato" }];

describe("loadAnalysisUnits (#701)", () => {
  beforeEach(() => {
    vi.mocked(readAnalysisEngine).mockResolvedValue("code_jev");
    vi.mocked(getEnableOverUnderExtraLines).mockResolvedValue(false);
    vi.mocked(marketsForAudience).mockImplementation(async (isAdmin) => (isAdmin ? ADMIN : USER));
  });

  it("conta pela audiência: comum 1, admin 1 a mais por mercado do LLM", async () => {
    expect((await loadAnalysisUnits(false, ["brasileirao_a"])).get("brasileirao_a")).toBe(1);
    expect((await loadAnalysisUnits(true, ["brasileirao_a"])).get("brasileirao_a")).toBe(2);
  });

  it("falha de leitura ou liga sem mercado → sem número, nunca lança", async () => {
    vi.mocked(marketsForAudience).mockResolvedValueOnce([]);
    expect((await loadAnalysisUnits(false, ["brasileirao_a"])).size).toBe(0);
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    vi.mocked(marketsForAudience).mockRejectedValueOnce(new Error("db"));
    expect((await loadAnalysisUnits(false, ["brasileirao_a"])).size).toBe(0);
  });
});
