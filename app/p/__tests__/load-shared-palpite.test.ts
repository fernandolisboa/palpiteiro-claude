// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PalpiteSetWithLines, DbPalpiteSet } from "@/lib/db/queries/palpites";
import type { DbMatch } from "@/lib/db/queries/predictions";
import type { PalpiteHeadline } from "@/db/schema";

// Mock da query de DB — o loader é unit-testado contra a query stubada (sem DB real).
// vi.hoisted: a fn precisa existir ANTES do vi.mock hoisted (senão TDZ no factory).
const { getSharedPalpiteSet } = vi.hoisted(() => ({
  getSharedPalpiteSet: vi.fn(),
}));
vi.mock("@/lib/db/queries/palpites", async (orig) => {
  const actual = await orig<typeof import("@/lib/db/queries/palpites")>();
  return { ...actual, getSharedPalpiteSet };
});
// #683: o mapper de verdade, mas sempre com os times, pra provar que o loader tira o
// `weighed` mesmo quando o mapper o monta (D1 do PLAN-683).
vi.mock("@/lib/view/palpites-headline", async (orig) => {
  const actual = await orig<typeof import("@/lib/view/palpites-headline")>();
  return {
    ...actual,
    toPalpiteHeadlineViewFromSet: (
      set: PalpiteSetWithLines,
      opts: Parameters<typeof actual.toPalpiteHeadlineViewFromSet>[1],
    ) => actual.toPalpiteHeadlineViewFromSet(set, { ...opts, teams: WEIGHED_TEAMS }),
  };
});

import {
  loadSharedPalpite,
  NEUTRAL_DESCRIPTION,
} from "@/app/p/[id]/load-shared-palpite";
import { resolvePregamePick } from "@/lib/ai/palpites/pick";
import { codeJev, mr, ou, VIRA } from "@/lib/ai/palpites/__tests__/weighed-fixtures";
import { toPalpiteHeadlineViewFromSet } from "@/lib/view/palpites-headline";

const WEIGHED_TEAMS = {
  home: { name: "Atlético-MG", short: "CAM" },
  away: { name: "Boca Juniors", short: "BOC" },
};

// loadSharedPalpite é embrulhado em React cache() → MEMOIZA por argumento no processo de
// teste. Cada `it` usa um UUID FRESCO pra não colidir com a entrada cacheada de outro teste.
let _seq = 0;
function freshUuid(): string {
  _seq += 1;
  const hex = _seq.toString(16).padStart(12, "0");
  // Formato UUID v4 válido (nibble de versão "4", de variante "8") — z.string().uuid() exige.
  return `22222222-2222-4222-8222-${hex}`;
}

const HEADLINE: PalpiteHeadline = {
  verdict: "Vai dar Palmeiras",
  confidence: "media",
  narrative: "Verdão melhor em casa.",
  citedMarkets: ["Resultado (1X2)"],
  sourcePredictionIds: ["leak-pred-1"],
};

function makeSet(over: Partial<DbPalpiteSet> = {}): PalpiteSetWithLines {
  return {
    palpiteSet: {
      id: "11111111-1111-1111-1111-111111111111",
      matchId: "match-1",
      userId: "leak-user",
      aiCallId: "leak-call",
      modelVersion: "leak-model",
      promptVersion: "leak-prompt",
      headline: HEADLINE,
      sharedAt: new Date(),
      isLive: false,
      liveState: null,
      createdAt: new Date(),
      ...over,
    },
    aiCall: null,
    palpites: [
      {
        id: "line-1",
        palpiteSetId: "11111111-1111-1111-1111-111111111111",
        type: "exact_score",
        text: "Palmeiras 2 x 1",
        params: { home: 2, away: 1 },
        settleable: true,
        createdAt: new Date(),
        outcome: null,
      },
    ],
  };
}

function makeMatch(over: Partial<DbMatch> = {}): DbMatch {
  return {
    id: "match-1",
    externalId: "ext-1",
    league: "brasileirao_a",
    homeTeam: "SE Palmeiras",
    awayTeam: "SC Corinthians Paulista",
    kickoffAt: new Date("2026-05-15T19:00:00Z"),
    status: "scheduled",
    homeScore: null,
    awayScore: null,
    ...over,
  } as DbMatch;
}

beforeEach(() => {
  getSharedPalpiteSet.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("loadSharedPalpite — 3 triggers de 404 (ADR §6)", () => {
  it("(i) id não-UUID → null SEM tocar a query (uuid antes da query, evita 22P02)", async () => {
    const out = await loadSharedPalpite("not-a-uuid");
    expect(out).toBeNull();
    expect(getSharedPalpiteSet).not.toHaveBeenCalled();
  });

  it("(ii) UUID válido, query retorna null (sem row / shared_at NULL) → null", async () => {
    getSharedPalpiteSet.mockResolvedValue(null);
    const id = freshUuid();
    const out = await loadSharedPalpite(id);
    expect(out).toBeNull();
    expect(getSharedPalpiteSet).toHaveBeenCalledWith(id);
  });

  it("(iii) row presente mas mapper retorna null (sem headline) → null", async () => {
    getSharedPalpiteSet.mockResolvedValue({
      palpiteSetWithLines: makeSet({ headline: null }),
      match: makeMatch(),
    });
    const out = await loadSharedPalpite(freshUuid());
    expect(out).toBeNull();
  });

  it("happy path → view + match projetado", async () => {
    getSharedPalpiteSet.mockResolvedValue({
      palpiteSetWithLines: makeSet(),
      match: makeMatch(),
    });
    const out = await loadSharedPalpite(freshUuid());
    expect(out).not.toBeNull();
    expect(out!.view.verdict).toBe("Vai dar Palmeiras");
    expect(out!.match.homeTeam).toBe("SE Palmeiras");
  });
});

describe("loadSharedPalpite — placar final", () => {
  const finished = { status: "finished", homeScore: 3, awayScore: 0 } as const;
  it.each([
    ["jogo jogado", false, { home: 3, away: 0 }],
    ["W.O. (ADR 0075)", true, null],
  ] as const)("%s", async (_name, awarded, finalScore) => {
    getSharedPalpiteSet.mockResolvedValue({
      palpiteSetWithLines: makeSet(),
      match: makeMatch({ ...finished, awarded }),
    });
    const out = await loadSharedPalpite(freshUuid());
    expect(out!.match.finalScore).toEqual(finalScore);
  });
});

describe("loadSharedPalpite — guard de texto público (ADR §2d/§2e / #438)", () => {
  it("veredito com decimal ('2.10') → null (404, prefer-skip) — página, metadata e OG", async () => {
    getSharedPalpiteSet.mockResolvedValue({
      palpiteSetWithLines: makeSet({
        headline: { ...HEADLINE, verdict: "Palmeiras a 2.10 é presente" },
      }),
      match: makeMatch(),
    });
    const out = await loadSharedPalpite(freshUuid());
    expect(out).toBeNull();
  });

  it("narrativa com '%' → narrativa vazia, resto da view intacto", async () => {
    getSharedPalpiteSet.mockResolvedValue({
      palpiteSetWithLines: makeSet({
        headline: { ...HEADLINE, narrative: "Palmeiras tem 62% de chance." },
      }),
      match: makeMatch(),
    });
    const out = await loadSharedPalpite(freshUuid());
    expect(out).not.toBeNull();
    expect(out!.view.narrative).toBe("");
    expect(out!.view.verdict).toBe("Vai dar Palmeiras");
  });

  it("ADR 0065: o raciocínio do run fica fora da página pública", async () => {
    getSharedPalpiteSet.mockResolvedValue({
      palpiteSetWithLines: makeSet({
        headline: {
          ...HEADLINE,
          reasoning: [{ id: "user_context", status: "done", label: "Seu contexto extra foi lido" }],
        },
      }),
      match: makeMatch(),
    });
    const out = await loadSharedPalpite(freshUuid());
    expect(out).not.toBeNull();
    expect(out!.view).not.toHaveProperty("reasoning");
  });

  it("#683: o que pesou fica fora da página pública", async () => {
    const pick = resolvePregamePick([
      mr(VIRA.odds, codeJev({ base: { home: 1, away: 1 }, jev: VIRA.jev, user: VIRA.user })),
      ou(...VIRA.ou),
    ]);
    expect(pick?.weighed).toBeTruthy();
    const set = makeSet({ headline: { ...HEADLINE, pick: pick! } });
    // O mapper (com os times do mock) monta o bloco; o loader o tira.
    expect(toPalpiteHeadlineViewFromSet(set, { league: "brasileirao_a" })?.weighed).toBeDefined();
    getSharedPalpiteSet.mockResolvedValue({ palpiteSetWithLines: set, match: makeMatch() });
    const out = await loadSharedPalpite(freshUuid());
    expect(out).not.toBeNull();
    expect(out!.view).not.toHaveProperty("weighed");
    expect(JSON.stringify(out)).not.toMatch(/%|weighed/);
  });

  it("narrativa limpa passa verbatim", async () => {
    getSharedPalpiteSet.mockResolvedValue({
      palpiteSetWithLines: makeSet(),
      match: makeMatch(),
    });
    const out = await loadSharedPalpite(freshUuid());
    expect(out!.view.narrative).toBe("Verdão melhor em casa.");
  });
});

describe("loadSharedPalpite — gate de placar por status (BLOCKER final-score)", () => {
  it("status='live' com placar populado → finalScore null (não mostra placar ao vivo)", async () => {
    getSharedPalpiteSet.mockResolvedValue({
      palpiteSetWithLines: makeSet(),
      match: makeMatch({ status: "live", homeScore: 1, awayScore: 0 }),
    });
    const out = await loadSharedPalpite(freshUuid());
    expect(out!.match.finalScore).toBeNull();
  });

  it("status='finished' → finalScore {home,away}", async () => {
    getSharedPalpiteSet.mockResolvedValue({
      palpiteSetWithLines: makeSet(),
      match: makeMatch({ status: "finished", homeScore: 2, awayScore: 1 }),
    });
    const out = await loadSharedPalpite(freshUuid());
    expect(out!.match.finalScore).toEqual({ home: 2, away: 1 });
  });

  it("status='postponed' com placar stale → finalScore null", async () => {
    getSharedPalpiteSet.mockResolvedValue({
      palpiteSetWithLines: makeSet(),
      match: makeMatch({ status: "postponed", homeScore: 3, awayScore: 3 }),
    });
    const out = await loadSharedPalpite(freshUuid());
    expect(out!.match.finalScore).toBeNull();
  });
});

describe("loadSharedPalpite — projeção pública não vaza o raw match", () => {
  it("o match projetado só tem homeTeam/awayTeam/league/finalScore", async () => {
    getSharedPalpiteSet.mockResolvedValue({
      palpiteSetWithLines: makeSet(),
      match: makeMatch({ status: "finished", homeScore: 2, awayScore: 1 }),
    });
    const out = await loadSharedPalpite(freshUuid());
    expect(Object.keys(out!.match).sort()).toEqual(
      ["awayTeam", "finalScore", "homeTeam", "league"].sort(),
    );
  });

  // makeSet() popula os 5 marcadores de proveniência (userId/aiCallId/modelVersion/
  // promptVersion/sourcePredictionIds). Asserir sobre o `out` INTEIRO (view + match)
  // cobre a fronteira row→view do mapper end-to-end: uma regressão que copiasse
  // proveniência pra view apareceria aqui, não só na projeção do match (review #384).
  it("nem view nem match emitem qualquer campo de proveniência", async () => {
    getSharedPalpiteSet.mockResolvedValue({
      palpiteSetWithLines: makeSet(),
      match: makeMatch({ status: "finished", homeScore: 2, awayScore: 1 }),
    });
    const out = await loadSharedPalpite(freshUuid());
    const serialized = JSON.stringify(out);
    for (const secret of [
      "leak-pred-1",
      "leak-user",
      "leak-call",
      "leak-model",
      "leak-prompt",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });
});

describe("NEUTRAL_DESCRIPTION — firewall-safe", () => {
  it("não carrega 'Recomendações de aposta' nem linguagem de valor", () => {
    expect(NEUTRAL_DESCRIPTION).not.toContain("Recomendações de aposta");
    expect(NEUTRAL_DESCRIPTION).not.toMatch(/%/);
  });
});
