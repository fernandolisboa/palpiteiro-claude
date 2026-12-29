import { describe, expect, it } from "vitest";

import type { PalpiteHeadline } from "@/db/schema";
import { codeJev, mr, ou, VIRA } from "@/lib/ai/palpites/__tests__/weighed-fixtures";
import { resolvePregamePick } from "@/lib/ai/palpites/pick";
import { containsValueLanguage } from "@/lib/ai/palpites/value-language-guard";
import type { PalpiteSetWithLines } from "@/lib/db/queries/palpites";
import { liveColumns, liveStampFromState } from "@/lib/live/stamp";
import {
  PALPITE_DISCLAIMER,
  toDimensionViews,
  toListPalpiteView,
  toPalpiteHeadlineView,
  toPalpiteHeadlineViewFromSet,
  type PalpiteHeadlineSource,
  type PalpiteHeadlineView,
} from "@/lib/view/palpites-headline";

// headline POVOADO de propósito + uma proveniência cheia: a asserção-chave é que
// sourcePredictionIds (interno) NÃO atravessa pra view, e que NENHUM número de valor
// aparece. Espelha o guard de lib/view/__tests__/palpites.test.ts (aiCall nunca vaza).
const headline: PalpiteHeadline = {
  verdict: "Vai dar Flamengo",
  confidence: "alta",
  narrative: "O Fla vem voando em casa.",
  citedMarkets: ["Resultado (1X2)", "Over/Under gols"],
  sourcePredictionIds: ["pred-1", "pred-2", "pred-3"],
};

const LEAGUE = "brasileirao_a" as const;

function source(
  over: Partial<PalpiteHeadlineSource> = {},
): PalpiteHeadlineSource {
  return {
    headline,
    probableScore: { home: 2, away: 1 },
    outcome: null,
    ...over,
  };
}

// ─── PALPITE_DISCLAIMER (rótulo regulatório estático, ADR 0031 §5 / #376) ──────

describe("PALPITE_DISCLAIMER", () => {
  it("existe, é não-vazio e é firewall-clean (containsValueLanguage === false)", () => {
    expect(typeof PALPITE_DISCLAIMER).toBe("string");
    expect(PALPITE_DISCLAIMER.length).toBeGreaterThan(0);
    // O disclaimer estático NUNCA pode carregar linguagem de valor (firewall leg b/c).
    expect(containsValueLanguage(PALPITE_DISCLAIMER)).toBe(false);
  });
});

describe("toPalpiteHeadlineView", () => {
  it("mapeia verdict/probableScore/confidence/narrative/citedMarkets; badge null quando pendente; dimensions vazio por default", () => {
    const v = toPalpiteHeadlineView(source());
    expect(v).toEqual({
      verdict: "Vai dar Flamengo",
      probableScore: { home: 2, away: 1 },
      confidence: "alta",
      narrative: "O Fla vem voando em casa.",
      citedMarkets: ["Resultado (1X2)", "Over/Under gols"],
      badge: null,
      dimensions: [],
    });
  });

  it("#649: a P do motor (confidenceProbPct/confidenceSource) NÃO cruza pra view; null passa", () => {
    const v = toPalpiteHeadlineView(
      source({
        headline: {
          ...headline,
          confidence: "baixa",
          confidenceProbPct: 30.25,
          confidenceSource: "snapshot",
        },
      }),
    );
    expect(v.confidence).toBe("baixa");
    expect(JSON.stringify(v)).not.toContain("30.25");
    expect(v).not.toHaveProperty("confidenceProbPct");
    expect(v).not.toHaveProperty("confidenceSource");
    expect(
      toPalpiteHeadlineView(
        source({
          headline: { ...headline, confidence: null, confidenceProbPct: null, confidenceSource: "none" },
        }),
      ).confidence,
    ).toBeNull();
  });

  it("#668: o palpite decidido em código (pick) e o `templated` NÃO cruzam pra view", () => {
    const v = toPalpiteHeadlineView(
      source({
        headline: {
          ...headline,
          confidence: "media",
          confidenceProbPct: 41.37,
          confidenceSource: "market",
          pick: {
            rule: "most_likely_v1",
            source: "market",
            outcome: "away",
            score: { home: 1, away: 2 },
            scorePct: 11.83,
            probs: { home: 31.2, draw: 27.43, away: 41.37 },
            marginPp: 10.17,
            firstHalfScore: { home: 0, away: 1 },
            firstToScore: "away",
            lambda: { home: 1.1, away: 1.45 },
            base: { home: 1.12, away: 1.4 },
            multipliers: { home: 0.98, away: 1.04 },
            rho: -0.08,
            basePredictionId: "pred-1",
            predictionCreatedAt: "2026-11-21T18:00:00.000Z",
            fit: null,
          },
          templated: { verdict: true, narrative: false, reason: "verdictOutcome" },
        },
      }),
    );
    expect(v).not.toHaveProperty("pick");
    expect(v).not.toHaveProperty("templated");
    const json = JSON.stringify(v);
    for (const leaked of ["41.37", "most_likely", "market", "pred-1", "lambda"]) {
      expect(json).not.toContain(leaked);
    }
  });

  it("badge = outcome.result quando liquidado (won/lost)", () => {
    expect(toPalpiteHeadlineView(source({ outcome: { result: "won", voidReason: null } })).badge).toBe(
      "won",
    );
    expect(
      toPalpiteHeadlineView(source({ outcome: { result: "lost", voidReason: null } })).badge,
    ).toBe("lost");
  });

  it("#378: thread headline.sources → view.sources quando presente (tool output, render verbatim)", () => {
    const sources = [
      { title: "Palmeiras confirma escalação", url: "https://ge.globo.com/a" },
      { title: "Verdão vem embalado em casa", url: "https://espn.com.br/b" },
    ];
    const v = toPalpiteHeadlineView(source({ headline: { ...headline, sources } }));
    expect(v.sources).toEqual(sources);
  });

  it("narrativa gravada com casa de apostas perde só a frase", () => {
    const narrative = "Mandante embalado. É a rodada do Brasileirão Betano! Visitante cansado.";
    const v = toPalpiteHeadlineView(source({ headline: { ...headline, narrative } }));
    expect(v.narrative).toBe("Mandante embalado. Visitante cansado.");
    const old = { id: "x", verdict: "Vitória no Brasileirão Betano", confidence: null };
    const row = toListPalpiteView({ ...old, narrative, probableScore: null });
    expect(row.narrative).toBe("Mandante embalado. Visitante cansado.");
    expect(row.verdict).toBe("Vitória no Brasileirão");
  });

  it("#701: fonte gravada com casa de apostas no título ou no link não aparece", () => {
    const ok = { title: "Pedro volta", url: "https://ge.globo.com/a" };
    const bad = [
      { title: "Tabela do Brasileirão Betano", url: "https://ge.globo.com/b" },
      { title: "Onde assistir", url: "https://ge.globo.com/brasileirao-betano/c" },
    ];
    const view = (sources: typeof bad) =>
      toPalpiteHeadlineView(source({ headline: { ...headline, sources } }));
    expect(view([ok, ...bad]).sources).toEqual([ok]);
    expect(view(bad).sources).toBeUndefined();
  });

  it("#378: view.sources é undefined quando a manchete não carrega sources (sets pré-#377)", () => {
    // O fixture `headline` não tem sources → o passthrough rende undefined (seção escondida).
    expect(toPalpiteHeadlineView(source()).sources).toBeUndefined();
  });

  it("ADR 0065: headline.reasoning → view.reasoning validado; ausente ou lixo → sem campo", () => {
    const reasoning: NonNullable<PalpiteHeadlineView["reasoning"]> = [
      { id: "odds", status: "done", label: "Preços do mercado lidos", detail: ["Ambas marcam"] },
    ];
    const v = toPalpiteHeadlineView(source({ headline: { ...headline, reasoning } }));
    expect(v.reasoning).toEqual(reasoning);
    expect(toPalpiteHeadlineView(source()).reasoning).toBeUndefined();
    expect(
      toPalpiteHeadlineView(
        source({ headline: { ...headline, reasoning: "x" as never } }),
      ),
    ).not.toHaveProperty("reasoning");
  });

  it("NÃO vaza sourcePredictionIds nem nenhum número de valor (firewall leg c)", () => {
    const v = toPalpiteHeadlineView(source({ outcome: { result: "won", voidReason: null } }));
    const serialized = JSON.stringify(v);
    expect(serialized).not.toContain("sourcePredictionIds");
    expect(serialized).not.toContain("pred-1");
    // Estruturalmente: a view não tem chave de valor.
    for (const k of ["edgePct", "ev", "evPerUnit", "stakeUnits", "oddAtRecommendation", "yield"]) {
      expect(k in v).toBe(false);
    }
    expect("sourcePredictionIds" in v).toBe(false);
  });
});

// ─── toPalpiteHeadlineViewFromSet (mapper do set persistido) ──────────────────

type SetLine = PalpiteSetWithLines["palpites"][number];

function line(over: Partial<SetLine> = {}): SetLine {
  return {
    id: "line-1",
    palpiteSetId: "set-1",
    type: "exact_score",
    text: "2 a 1 pro mandante",
    params: { home: 2, away: 1 },
    settleable: true,
    createdAt: new Date("2026-06-01T12:00:00Z"),
    outcome: null,
    ...over,
  };
}

function setWith(
  over: { headline?: PalpiteHeadline | null; lines?: SetLine[] } = {},
): PalpiteSetWithLines {
  return {
    palpiteSet: {
      id: "set-1",
      matchId: "match-1",
      userId: "user-1",
      aiCallId: null,
      modelVersion: "claude-haiku-4-5",
      promptVersion: "palpites_v2",
      headline: over.headline === undefined ? headline : over.headline,
      sharedAt: null,
      isLive: false,
      liveState: null,
      createdAt: new Date("2026-06-01T12:00:00Z"),
    },
    aiCall: null,
    palpites: over.lines ?? [line()],
  };
}

// Helpers de linhas settleable não-exact_score (dimensões da ficha).
function dimLine(over: Partial<SetLine> & Pick<SetLine, "id" | "type" | "text">): SetLine {
  return {
    palpiteSetId: "set-1",
    params: null,
    settleable: true,
    createdAt: new Date("2026-06-01T12:00:00Z"),
    outcome: null,
    ...over,
  };
}

describe("toPalpiteHeadlineViewFromSet", () => {
  it("set persistido → view (manchete + placar provável da linha exact_score); dimensions vazio sem outras rows", () => {
    expect(toPalpiteHeadlineViewFromSet(setWith(), { league: LEAGUE })).toEqual({
      verdict: "Vai dar Flamengo",
      probableScore: { home: 2, away: 1 },
      confidence: "alta",
      narrative: "O Fla vem voando em casa.",
      citedMarkets: ["Resultado (1X2)", "Over/Under gols"],
      badge: null,
      dimensions: [],
    });
  });

  it("#354: dimensões settleable não-exact_score mapeiam pra `dimensions` (label do text, badge do outcome); exact_score NÃO entra", () => {
    const v = toPalpiteHeadlineViewFromSet(
      setWith({
        lines: [
          line(),
          dimLine({ id: "m", type: "margin", text: "Mandante ganha por 2+" }),
          dimLine({
            id: "fh",
            type: "first_half_score",
            text: "1º tempo: 1–0",
            outcome: { result: "won", voidReason: null },
          }),
          dimLine({
            id: "ft",
            type: "first_to_score",
            text: "Mandante marca primeiro",
            outcome: { result: "lost", voidReason: null },
          }),
        ],
      }), { league: LEAGUE });
    expect(v?.dimensions).toEqual([
      { label: "Mandante ganha por 2+", badge: null },
      { label: "1º tempo: 1–0", badge: "won" },
      { label: "Mandante marca primeiro", badge: "lost" },
    ]);
    // exact_score continua sendo a manchete, fora de dimensions.
    expect(v?.dimensions.some((d) => d.label.includes("provável"))).toBe(false);
    // Firewall: nenhum número de valor nos labels.
    const serialized = JSON.stringify(v?.dimensions);
    for (const term of ["edge", "ev", "stake", "odd", "yield", "R$", "%"]) {
      expect(serialized.toLowerCase()).not.toContain(term.toLowerCase());
    }
  });

  it("#378: sources da manchete do set atravessam pro view (mapper do set herda o passthrough)", () => {
    const sources = [
      { title: "Flamengo confirma time titular", url: "https://ge.globo.com/fla" },
    ];
    const v = toPalpiteHeadlineViewFromSet(
      setWith({ headline: { ...headline, sources } }), { league: LEAGUE });
    expect(v?.sources).toEqual(sources);
  });

  it("headline null (set antigo pré-#353) → null", () => {
    expect(toPalpiteHeadlineViewFromSet(setWith({ headline: null }), { league: LEAGUE })).toBeNull();
  });

  it("sem linha exact_score → null", () => {
    const onlyFun = setWith({
      lines: [line({ type: "red_card", params: null, settleable: false })],
    });
    expect(toPalpiteHeadlineViewFromSet(onlyFun, { league: LEAGUE })).toBeNull();
  });

  it("linha exact_score sem params → null", () => {
    const noParams = setWith({ lines: [line({ params: null })] });
    expect(toPalpiteHeadlineViewFromSet(noParams, { league: LEAGUE })).toBeNull();
  });

  it("outcome settled (won/lost) da linha → badge", () => {
    expect(
      toPalpiteHeadlineViewFromSet(
        setWith({ lines: [line({ outcome: { result: "won", voidReason: null } })] }), { league: LEAGUE })?.badge,
    ).toBe("won");
    expect(
      toPalpiteHeadlineViewFromSet(
        setWith({ lines: [line({ outcome: { result: "lost", voidReason: null } })] }), { league: LEAGUE })?.badge,
    ).toBe("lost");
  });

  it("#354 / minor K: fresh (toDimensionViews sobre rows em memória) == reload (toPalpiteHeadlineViewFromSet) — sem glitch", () => {
    const lines = [
      line(),
      dimLine({ id: "m", type: "margin", text: "Mandante ganha por 2+" }),
      dimLine({ id: "fh", type: "first_half_score", text: "1º tempo: 1–0" }),
    ];
    // Fresh: as rows recém-geradas têm outcome=null.
    const fresh = toDimensionViews(lines, LEAGUE);
    // Reload: o mesmo set persistido (outcome=null ainda) → dimensions iguais.
    const reload = toPalpiteHeadlineViewFromSet(setWith({ lines }), { league: LEAGUE })?.dimensions;
    expect(fresh).toEqual(reload);
  });

  it("#419: a linha cards fun-only (settleable=false) NÃO entra no HERO (toDimensionViews a filtra) — fresh == reload", () => {
    const lines = [
      line(),
      dimLine({ id: "m", type: "margin", text: "Mandante ganha por 2+" }),
      // Linha cards fun-only: settleable=false → filtrada do hero (#394 a promove).
      dimLine({
        id: "c",
        type: "cards",
        text: "6+ cartões amarelos",
        params: { line: 6, scope: "total" },
        settleable: false,
      }),
    ];
    const fresh = toDimensionViews(lines, LEAGUE);
    const reload = toPalpiteHeadlineViewFromSet(setWith({ lines }), { league: LEAGUE })?.dimensions;
    // A dimensão cards NÃO aparece em nenhum dos caminhos (settleable=false → filtrada).
    expect(fresh.some((d) => d.label.includes("cartões"))).toBe(false);
    expect(fresh).toEqual([{ label: "Mandante ganha por 2+", badge: null }]);
    // Paridade fresh == reload mantida (a #354 anti-glitch invariant segue de pé).
    expect(fresh).toEqual(reload);
  });
});

describe("toPalpiteHeadlineView — palpite ao vivo (#594)", () => {
  it("set ao vivo ganha o selo do momento; pré-jogo não", () => {
    const cols = liveColumns(
      liveStampFromState(
        {
          statusShort: "2H",
          elapsed: 63,
          extra: null,
          minuteLabel: "63'",
          score: { home: 1, away: 0 },
          red: { home: 0, away: 0 },
          fetchedAt: new Date("2026-06-01T12:00:00Z"),
        },
        new Date("2026-06-01T12:00:10Z"),
      ),
    );
    const live = toPalpiteHeadlineView(source({ live: cols }));
    expect(live.liveLabel).toBe("palpite aos 63' (1–0)");
    expect(containsValueLanguage(live.liveLabel!)).toBe(false);
    expect(toPalpiteHeadlineView(source()).liveLabel).toBeUndefined();
    expect(
      toPalpiteHeadlineView(source({ live: { isLive: false, liveState: null } })).liveLabel,
    ).toBeUndefined();
  });
});

describe("toListPalpiteView (lista de jogos, #662)", () => {
  const base = { id: "set-1", verdict: "Casa vence", narrative: "Resumo.", confidence: "alta" };

  it("passa veredito, narrativa, confiança e placar", () => {
    expect(toListPalpiteView({ ...base, probableScore: { home: 2, away: 1 } })).toEqual({
      id: "set-1",
      verdict: "Casa vence",
      narrative: "Resumo.",
      confidence: "alta",
      probableScore: { home: 2, away: 1 },
    });
  });

  it("placar ausente ou com forma inválida vira null; confiança desconhecida também", () => {
    for (const probableScore of [null, undefined, { home: "2", away: 1 }, { home: 1.5, away: 0 }]) {
      expect(toListPalpiteView({ ...base, probableScore }).probableScore).toBeNull();
    }
    expect(toListPalpiteView({ ...base, confidence: "talvez", probableScore: null }).confidence).toBeNull();
    expect(toListPalpiteView({ ...base, confidence: null, probableScore: null }).confidence).toBeNull();
  });
});

// ─── #683: o que pesou ───────────────────────────────────────────────────────

describe("weighed (#683)", () => {
  const TEAMS = {
    home: { name: "Atlético-MG", short: "CAM" },
    away: { name: "Boca Juniors", short: "BOC" },
  };
  const pick = resolvePregamePick([
    mr(VIRA.odds, codeJev({ base: { home: 1, away: 1 }, jev: VIRA.jev, user: VIRA.user })),
    ou(...VIRA.ou),
  ])!;
  const withPick = { ...headline, pick };

  it("só com os times e um pick com weighed válido", () => {
    expect(toPalpiteHeadlineView(source({ headline: withPick })).weighed).toBeUndefined();
    const v = toPalpiteHeadlineView(source({ headline: withPick, teams: TEAMS }));
    expect(v.weighed?.winner).toBe("away");
    expect(v.weighed?.rows).toHaveLength(3);
    const fromSet = toPalpiteHeadlineViewFromSet(setWith({ headline: withPick }), { league: LEAGUE, teams: TEAMS });
    expect(fromSet?.weighed).toEqual(v.weighed);
  });

  it("set antigo (sem pick ou sem weighed): sem o campo", () => {
    expect(toPalpiteHeadlineView(source({ teams: TEAMS }))).not.toHaveProperty("weighed");
    const { weighed: _w, ...oldPick } = pick;
    void _w;
    const old = { ...headline, pick: oldPick as typeof pick };
    expect(toPalpiteHeadlineView(source({ headline: old, teams: TEAMS }))).not.toHaveProperty("weighed");
    const refused = { ...headline, pick: { ...pick, weighed: null } };
    expect(toPalpiteHeadlineView(source({ headline: refused, teams: TEAMS }))).not.toHaveProperty("weighed");
  });

  it("conta as notícias citadas no 'Também lido'", () => {
    const v = toPalpiteHeadlineView(
      source({ headline: { ...withPick, sources: [{ title: "a", url: "https://ge.globo.com/a" }] }, teams: TEAMS }),
    );
    expect(v.weighed?.alsoRead?.text).toContain("1 notícia do ge citada");
  });
});

describe("anulada, não conferida e cartões sem cobertura (ADR 0075)", () => {
  it("W.O.: badge void com o motivo", () => {
    const v = toPalpiteHeadlineView(
      source({ outcome: { result: "void", voidReason: "walkover" } }),
    );
    expect(v.badge).toBe("void");
    expect(v.voidNote).toContain("W.O.");
    expect(containsValueLanguage(v.voidNote!)).toBe(false);
  });

  it("sem dado pra conferir: badge unchecked; anulação manual não tem motivo", () => {
    const badgeOf = (voidReason: "no_result" | null) =>
      toPalpiteHeadlineView(source({ outcome: { result: "void", voidReason } }));
    expect(badgeOf("no_result")).toMatchObject({ badge: "unchecked" });
    expect(badgeOf(null)).toMatchObject({ badge: "void" });
    expect(badgeOf(null)).not.toHaveProperty("voidNote");
  });

  it("dimensão sem o dado vira 'unchecked'; cartões em liga sem fonte viram 'fun', nunca 'Em aberto'", () => {
    const badges = toDimensionViews(
      [
        line({ type: "first_half_score", outcome: { result: "void", voidReason: "no_data" } }),
        line({ type: "clean_sheet", outcome: null }),
        line({ type: "cards", settleable: true, outcome: null }),
      ],
      LEAGUE,
    ).map((d) => d.badge);
    expect(badges).toEqual(["unchecked", null, "fun"]);
  });
});
