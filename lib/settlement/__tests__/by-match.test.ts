import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const markChecked = vi.fn();
const markAnswered = vi.fn();
vi.mock("@/lib/db/queries/matches", () => ({
  markMatchResultAnswered: (...args: unknown[]) => markAnswered(...args),
  markMatchResultChecked: (...args: unknown[]) => markChecked(...args),
}));

import type { VoidReason } from "@/db/schema";
import { __setSportsDataProviderForTesting } from "@/lib/providers/sports-data";
import type {
  FixtureRef,
  NormalizedFixtureResult,
  SportsDataProvider,
} from "@/lib/providers/sports-data/types";
import {
  createSettler,
  settleByMatch,
  type PendingMatch,
  type SettlerSummary,
} from "@/lib/settlement/by-match";

const NOW = new Date("2026-06-20T12:00:00Z");
const HOUR = 60 * 60 * 1000;

function match(
  id: string,
  hoursAgo: number,
  over: Partial<PendingMatch> = {},
): PendingMatch {
  return {
    matchId: id,
    league: "brasileirao_a",
    kickoffAt: new Date(NOW.getTime() - hoursAgo * HOUR),
    homeTeam: id,
    awayTeam: "Visitante",
    resultCheckedAt: null,
    resultAnsweredAt: null,
    ...over,
  };
}

function settlerFor(rows: PendingMatch[]) {
  const written: string[] = [];
  const summary: SettlerSummary<"won" | "void"> = {
    considered: rows.length,
    settled: 0,
    alreadySettled: 0,
    skipped: 0,
    errors: 0,
    byResult: { won: 0, void: 0 },
  };
  type Outcome = { result: "won" | "void"; voidReason: VoidReason | null };
  const settler = createSettler({
    scope: "test",
    rows,
    summary,
    rowId: (r) => r.matchId,
    compute: async (): Promise<Outcome> => ({ result: "won", voidReason: null }),
    voided: (_r, voidReason) => ({ result: "void", voidReason }),
    insert: async (r) => {
      written.push(r.matchId);
      return true;
    },
  });
  return { settler, summary, written };
}

const FINISHED: NormalizedFixtureResult = {
  status: "finished",
  regulationScore: { home: 1, away: 0 },
};

function installProvider(
  resultFor: (ref: FixtureRef) => Promise<NormalizedFixtureResult | undefined>,
) {
  const getFixtureResult = vi.fn(resultFor);
  __setSportsDataProviderForTesting({
    getFixtureResult,
  } as unknown as SportsDataProvider);
  return getFixtureResult;
}

beforeEach(() => {
  markChecked.mockReset().mockResolvedValue(undefined);
  markAnswered.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  __setSportsDataProviderForTesting(undefined);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("settleByMatch (#690)", () => {
  it("grava um jogo antes de consultar o próximo", async () => {
    const { settler, written } = settlerFor([match("a", 4), match("b", 5)]);
    installProvider(async (ref) => {
      if (ref.homeTeam === "b") expect(written).toEqual(["a"]);
      return FINISHED;
    });
    await settleByMatch([settler], { now: NOW });
    expect(written).toEqual(["a", "b"]);
  });

  it("consulta travada vira falha e o próximo jogo liquida", async () => {
    vi.useFakeTimers();
    const { settler, summary, written } = settlerFor([
      match("travado", 4),
      match("bom", 30),
    ]);
    installProvider((ref) =>
      ref.homeTeam === "travado"
        ? new Promise(() => {})
        : Promise.resolve(FINISHED),
    );
    const run = settleByMatch([settler], { now: NOW });
    await vi.advanceTimersByTimeAsync(80_000);
    await run;
    expect(written).toEqual(["bom"]);
    expect(summary.errors).toBe(1);
  });

  it("falha da lista do dia não é repetida pros outros jogos da mesma liga e dia", async () => {
    const { settler, summary } = settlerFor([
      match("a", 4),
      match("b", 4),
      match("c", 4, { league: "serie_a" }),
    ]);
    const spy = installProvider(async (ref) => {
      if (ref.league === "brasileirao_a") throw new Error("429");
      return FINISHED;
    });
    await settleByMatch([settler], { now: NOW });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(summary).toMatchObject({ errors: 2, settled: 1 });
  });

  it("sem tempo, o resto fica pra próxima rodada", async () => {
    const { settler, written } = settlerFor([match("a", 4), match("b", 5)]);
    let clock = 0;
    installProvider(async () => {
      clock += 140_000;
      return FINISHED;
    });
    const stats = await settleByMatch([settler], { now: NOW, clock: () => clock });
    expect(written).toEqual(["a"]);
    expect(stats).toEqual({ matches: 2, checked: 1, deferred: 1 });
  });

  it("recentes sempre; atrasados em rodízio, no máximo 6, os há mais tempo sem consulta primeiro", async () => {
    const checked = (h: number) => ({
      resultCheckedAt: new Date(NOW.getTime() - h * HOUR),
    });
    const { settler } = settlerFor([
      match("recente", 4),
      match("visto-hoje", 200, checked(10)),
      match("visto-ontem", 200, checked(30)),
      ...["n1", "n2", "n3", "n4", "n5"].map((id, i) => match(id, 300 + i)),
      match("visto-anteontem", 200, checked(50)),
    ]);
    const spy = installProvider(async () => FINISHED);
    await settleByMatch([settler], { now: NOW });
    expect(spy.mock.calls.map(([ref]) => ref.homeTeam)).toEqual([
      "recente",
      "n1",
      "n2",
      "n3",
      "n4",
      "n5",
      "visto-anteontem",
    ]);
    // Só o rodízio anota a consulta.
    expect(markChecked).toHaveBeenCalledTimes(6);
    expect(markChecked).not.toHaveBeenCalledWith("recente", expect.anything());
  });

  it("anota a consulta do atrasado ANTES de fazê-la", async () => {
    const { settler } = settlerFor([match("velho", 200)]);
    const markedAtLookup: unknown[][] = [];
    installProvider(async () => {
      markedAtLookup.push(...markChecked.mock.calls);
      return FINISHED;
    });
    await settleByMatch([settler], { now: NOW });
    expect(markedAtLookup).toEqual([["velho", NOW]]);
  });

  it("só anota a resposta quando o provider respondeu, e uma vez só", async () => {
    const { settler } = settlerFor([
      match("respondeu", 200),
      match("ja-respondido", 201, { resultAnsweredAt: new Date(0) }),
      match("falhou", 202, { league: "serie_a" }),
    ]);
    installProvider(async (ref) => {
      if (ref.homeTeam === "falhou") throw new Error("fora do ar");
      return undefined;
    });
    await settleByMatch([settler], { now: NOW });
    expect(markChecked).toHaveBeenCalledTimes(3);
    expect(markAnswered.mock.calls).toEqual([["respondeu", NOW]]);
  });

  it("erro do banco num jogo não derruba os outros", async () => {
    const { settler, written } = settlerFor([match("x", 200), match("y", 201)]);
    markChecked.mockRejectedValueOnce(new Error("db"));
    installProvider(async () => FINISHED);
    await settleByMatch([settler], { now: NOW });
    expect(written).toEqual(["y"]);
  });
});
