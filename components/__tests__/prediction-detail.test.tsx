import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PredictionDetail } from "@/components/dashboard/prediction-detail";
import type { PredictionDetailView } from "@/lib/view/dashboard";

function view(over: {
  isPass?: boolean;
  outcome: Partial<NonNullable<PredictionDetailView["outcome"]>>;
}): PredictionDetailView {
  return {
    id: "p1",
    isPass: over.isPass ?? false,
    match: { home: "A", away: "B", league: "bsa", kickoff: "hoje", status: "finished", score: "1-0" },
    prediction: {
      rec: "Casa",
      market: "Resultado",
      confidence: "50%",
      edge: null,
      implied: "—",
      minOdd: "—",
      odd: "—",
      stake: "—",
      bookmaker: "—",
      rationale: "razão",
      factors: [],
      model: "Sonnet",
      promptVersion: "v1",
      createdAt: "ontem",
    },
    clv: { available: false, closingOdd: "—", oddsRatioPct: "—", noVigDeltaPp: "—" },
    outcome: {
      result: "void",
      profit: "0,00 u",
      profitTone: "zero",
      settlementMetric: { label: "placar", value: "1-0" },
      settledAt: "hoje",
      manual: false,
      voidNote: null,
      ...over.outcome,
    },
    aiCall: null,
    rawPayloads: null,
  };
}

const html = (v: PredictionDetailView) => renderToStaticMarkup(<PredictionDetail view={v} />);

describe("PredictionDetail — resultado", () => {
  it("'Sem aposta' não aparece como 'Anulada' nem com lucro verde", () => {
    const h = html(view({ isPass: true, outcome: {} }));
    expect(h).toContain("Sem aposta");
    expect(h).not.toContain("Anulada");
    expect(h).not.toContain("text-edge-fg");
    expect(h).not.toContain("0,00 u");
  });

  it("aposta anulada: selo 'Anulada' e lucro zero neutro", () => {
    const h = html(view({ outcome: {} }));
    expect(h).toContain("Anulada");
    expect(h).toContain("0,00 u");
    expect(h).not.toContain("text-edge-fg");
  });

  it("ganho verde, perda vermelha", () => {
    expect(
      html(view({ outcome: { result: "won", profit: "+1,00 u", profitTone: "positive" } })),
    ).toContain("text-edge-fg");
    expect(
      html(view({ outcome: { result: "lost", profit: "-1,00 u", profitTone: "negative" } })),
    ).toContain("text-destructive");
  });
});
