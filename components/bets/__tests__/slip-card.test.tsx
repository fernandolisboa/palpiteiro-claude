import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SlipCard } from "@/components/bets/slip-card";
import { deriveSlipStatus } from "@/lib/bets/slip-ledger";
import type { BetSlipHistoryRow, UserBetLegRow } from "@/lib/db/queries/user-bets";

const NOW = new Date("2026-10-15T15:00:00Z");
const TZ = "America/Sao_Paulo";

let legSeq = 0;
function leg(over: Partial<UserBetLegRow> = {}): UserBetLegRow {
  legSeq += 1;
  return {
    id: `leg-${legSeq}`,
    slipId: "slip-1",
    kind: "match_result",
    params: { selection: "home" },
    userOdd: "2.300",
    modelProbPct: "41.30",
    gradeSource: "scoreline_model",
    gradeStatus: "graded",
    pinnedPredictionId: null,
    settleable: true,
    modelSource: "dixon_coles",
    referenceOdd: "2.250",
    marketImpliedPct: "40.00",
    stakeUnits: null,
    suggestedStakeUnits: null,
    createdAt: NOW,
    outcome: null,
    ...over,
  };
}

function slip(
  legs: UserBetLegRow[],
  over: Partial<Omit<BetSlipHistoryRow, "legs" | "status">> = {},
): BetSlipHistoryRow {
  return {
    id: "slip-1",
    matchId: "m1",
    userId: "u1",
    rawInput: null,
    parseAiCallId: null,
    comboUserOdd: null,
    jointProbPct: null,
    mode: legs.length >= 2 ? "combinada" : "simples",
    stakeUnits: null,
    isLive: false,
    modelSnapshotId: null,
    liveState: null,
    createdAt: NOW,
    match: {
      homeTeam: "SE Palmeiras",
      awayTeam: "CR Flamengo",
      league: "brasileirao_a",
      kickoffAt: new Date("2026-10-15T22:00:00Z"),
      status: "scheduled",
    },
    ...over,
    legs,
    status: deriveSlipStatus(legs),
  };
}

const render = (s: BetSlipHistoryRow) =>
  renderToStaticMarkup(<SlipCard slip={s} now={NOW} timeZone={TZ} />);

const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("SlipCard (/apostas, #577)", () => {
  it("simples: um selo só (o do slip), sem selo na perna", () => {
    const html = render(slip([leg({ stakeUnits: "1.00" })]));
    expect(count(html, 'data-result="')).toBe(1);
    expect(count(html, "Em aberto")).toBe(1);
    expect(html).not.toContain("Combinada");
    expect(html).toContain("odd 2,30 · stake 1u · chance 41,3%");
  });

  it("combinada: eyebrow no topo, odd e stake do slip, selo por perna e sem rodapé antigo", () => {
    const html = render(
      slip(
        [leg({ outcome: null }), leg({ kind: "btts", params: { selection: "yes" } })],
        { comboUserOdd: "4.260", stakeUnits: "0.50" },
      ),
    );
    expect(html.indexOf("Combinada · 2 seleções")).toBeGreaterThan(-1);
    expect(html.indexOf("Combinada · 2 seleções")).toBeLessThan(html.indexOf("Palmeiras × Flamengo"));
    expect(html).toContain("4,26");
    expect(html).toContain("0,5u");
    expect(html).not.toContain("seu stake na combinada");
    expect(html).not.toContain("odd da combinada");
    // Slip + 2 pernas.
    expect(count(html, 'data-result="')).toBe(3);
    expect(html).toContain("Ambas marcam: sim");
  });

  it("perna 1X2 diz o nome curto do time", () => {
    const html = render(slip([leg()]));
    expect(html).toContain("Vitória do Palmeiras");
    expect(html).not.toContain("mandante");
  });

  it("detalhes: vantagem do modelo só dentro do <details>", () => {
    const html = render(slip([leg({ stakeUnits: "1.00" })]));
    const details = html.slice(html.indexOf("<details"));
    const before = html.slice(0, html.indexOf("<details"));
    expect(details).toContain("vantagem do modelo");
    expect(details).toContain("Dixon-Coles");
    expect(before).not.toContain("vantagem do modelo");
  });

  it("perna sem chance do modelo: sem <details>, mesmo com sugerido gravado", () => {
    const html = render(
      slip([
        leg({
          modelProbPct: null,
          gradeSource: "none",
          modelSource: null,
          marketImpliedPct: null,
          suggestedStakeUnits: "1.00",
        }),
      ]),
    );
    expect(html).not.toContain("<details");
    expect(html).not.toContain("sugerido");
  });

  it("jogo cancelado com aposta pendente: 'Jogo cancelado', nunca 'Em aberto'", () => {
    const html = render(
      slip([leg()], {
        match: {
          homeTeam: "SE Palmeiras",
          awayTeam: "CR Flamengo",
          league: "brasileirao_a",
          kickoffAt: new Date("2026-10-15T22:00:00Z"),
          status: "cancelled",
        },
      }),
    );
    expect(html).toContain("Jogo cancelado");
    expect(html).not.toContain("Em aberto");
  });

  it("combinada com perna pendente em jogo cancelado: nenhum 'Em aberto'", () => {
    const html = render(
      slip([leg({ outcome: wonOutcome() }), leg({ kind: "btts", params: { selection: "yes" } })], {
        match: {
          homeTeam: "SE Palmeiras",
          awayTeam: "CR Flamengo",
          league: "brasileirao_a",
          kickoffAt: new Date("2026-10-15T22:00:00Z"),
          status: "cancelled",
        },
      }),
    );
    expect(html).toContain("Jogo cancelado");
    expect(html).toContain("Acertou");
    expect(html).not.toContain("Em aberto");
  });

  it("combinada não conferida encerrada por tempo: perna sem resultado sem 'Em aberto'", () => {
    const s = slip(
      [
        leg({ kind: "btts", params: { selection: "yes" } }),
        leg({ kind: "corners", params: { selection: "over", line: 8.5 }, settleable: false }),
      ],
      {
        match: {
          homeTeam: "SE Palmeiras",
          awayTeam: "CR Flamengo",
          league: "brasileirao_a",
          kickoffAt: new Date("2026-10-15T09:00:00Z"),
          status: "scheduled",
        },
      },
    );
    // Na lista de abertas (jogo ainda não acabou) a perna pendente diz "Em aberto".
    expect(render(s)).toContain("Em aberto");
    const html = renderToStaticMarkup(<SlipCard slip={s} now={NOW} timeZone={TZ} closed />);
    expect(html).toContain("Não conferida");
    expect(html).toContain("não conferimos");
    expect(html).not.toContain("Em aberto");
  });

  it("acertou e não conferida", () => {
    expect(render(slip([leg({ outcome: wonOutcome() })]))).toContain("Acertou");
    const nc = render(slip([leg({ kind: "corners", params: { selection: "over", line: 8.5 }, settleable: false })]));
    expect(nc).toContain("Não conferida");
  });
});

describe("SlipCard anulada e não conferida (ADR 0075)", () => {
  it("W.O.: 'Anulada' com o motivo", () => {
    const html = render(slip([leg({ outcome: voidOutcome("walkover") })]));
    expect(html).toContain('data-result="void"');
    expect(html).toContain("fora de campo (W.O.)");
    expect(html).not.toContain("Em aberto");
  });

  it("combinada com uma perna sem dado: o slip e a perna dizem 'Não conferida'", () => {
    const html = render(
      slip([
        leg({ outcome: wonOutcome() }),
        leg({ kind: "btts", params: { selection: "yes" }, outcome: voidOutcome("no_data") }),
      ]),
    );
    expect(count(html, "Não conferida")).toBe(2);
    expect(html).toContain("Acertou");
    expect(html).toContain("Faltou um dado do jogo pra conferir.");
    expect(html).not.toContain("Anulada");
  });
});

describe("SlipCard ao vivo (#580)", () => {
  const stamp = {
    v: 1,
    source: "api_football",
    status: "2H",
    elapsed: 63,
    extra: null,
    minuteLabel: "63'",
    score: { home: 1, away: 0 },
    red: null,
    fetchedAt: "2026-10-15T22:50:00.000Z",
    recordedAt: "2026-10-15T22:50:20.000Z",
  };

  it("selo com o minuto e o placar do registro", () => {
    const html = render(slip([leg()], { isLive: true, liveState: stamp }));
    expect(html).toContain("ao vivo · 63&#x27; · 1–0");
  });

  it("carimbo ilegível: só 'ao vivo'; pré-jogo: sem selo", () => {
    const bad = render(slip([leg()], { isLive: true, liveState: { v: 9 } }));
    expect(bad).toContain(">ao vivo<");
    expect(render(slip([leg()]))).not.toContain("ao vivo");
  });
});

function voidOutcome(
  voidReason: NonNullable<UserBetLegRow["outcome"]>["voidReason"],
): UserBetLegRow["outcome"] {
  return { ...wonOutcome()!, result: "void", resultData: null, voidReason };
}

function wonOutcome(): UserBetLegRow["outcome"] {
  return {
    id: "o1",
    legId: "leg-x",
    result: "won",
    resultData: { homeScore: 2, awayScore: 1, totalGoals: 3 },
    voidReason: null,
    overrideByUserId: null,
    settledAt: NOW,
  };
}
