// @vitest-environment node
//
// Rodada completa da liquidação (#690, ADR 0075) contra Postgres real: recomendação,
// palpite e aposta do mesmo jogo chegam juntos ao fim, inclusive com W.O., cancelamento e
// dado que nunca vem.
import { PGlite } from "@electric-sql/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import * as schema from "@/db/schema";

// `@/lib/db` mockado pra apontar pro pglite. `realDb` é preenchido no beforeAll
// (depois das migrations). O Proxy delega tudo, incluindo `.batch` (shim abaixo).
let realDb: PgliteDatabase<typeof schema>;
let client: PGlite;

vi.mock("@/lib/db", () => ({
  db: new Proxy(
    {},
    {
      get(_t, prop) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const v = (realDb as any)[prop];
        return typeof v === "function" ? v.bind(realDb) : v;
      },
    },
  ),
}));

import { __setSportsDataProviderForTesting } from "@/lib/providers/sports-data";
import type {
  FixtureRef,
  NormalizedFixtureEvents,
  NormalizedFixtureResult,
  SportsDataProvider,
} from "@/lib/providers/sports-data/types";
import { runSettlement } from "@/lib/settlement/run";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const KICKOFF = new Date("2026-05-15T19:00:00Z");
const after = (ms: number) => new Date(KICKOFF.getTime() + ms);

const ids = {} as { userId: string; marketId: string; over: string };

// Um jogo com uma recomendação, dois palpites (placar e quem marca primeiro) e uma aposta.
async function seedMatch(homeTeam = "CR Flamengo") {
  const [m] = await realDb
    .insert(schema.matches)
    .values({
      externalId: homeTeam,
      league: "brasileirao_a",
      homeTeam,
      awayTeam: "Fluminense FC",
      kickoffAt: KICKOFF,
    })
    .returning();
  const [call] = await realDb
    .insert(schema.aiCalls)
    .values({
      userId: ids.userId,
      matchId: m.id,
      model: "stub",
      promptVersion: "over_under_v1",
      inputPayload: {},
      outputPayload: {},
      inputTokens: 0,
      outputTokens: 0,
      latencyMs: 0,
      costUsd: "0",
    })
    .returning();
  await realDb.insert(schema.predictions).values({
    matchId: m.id,
    userId: ids.userId,
    aiCallId: call.id,
    marketId: ids.marketId,
    selectionId: ids.over,
    marketParams: { line: 2.5 },
    recommendation: "over",
    confidencePct: "60",
    rationale: "stub",
    keyFactors: ["stub"],
    oddAtRecommendation: "1.900",
    stakeUnits: "1",
    modelVersion: "stub",
    promptVersion: "over_under_v1",
  });
  const [set] = await realDb
    .insert(schema.palpiteSets)
    .values({
      matchId: m.id,
      userId: ids.userId,
      aiCallId: null,
      modelVersion: "stub",
      promptVersion: "palpites_v14",
    })
    .returning();
  await realDb.insert(schema.palpites).values([
    {
      palpiteSetId: set.id,
      type: "exact_score",
      text: "2-1",
      params: { home: 2, away: 1 },
      settleable: true,
    },
    {
      palpiteSetId: set.id,
      type: "first_to_score",
      text: "Flamengo marca primeiro",
      params: { firstToScore: "home" },
      settleable: true,
    },
  ]);
  const [slip] = await realDb
    .insert(schema.betSlips)
    .values({
      matchId: m.id,
      userId: ids.userId,
      rawInput: "2 a 1",
      parseAiCallId: null,
    })
    .returning();
  await realDb.insert(schema.betLegs).values({
    slipId: slip.id,
    kind: "match_result",
    params: { selection: "home" },
    gradeSource: "scoreline_model",
    gradeStatus: "graded",
    settleable: true,
  });
  return m.id;
}

type Outcome = { result: string; voidReason: string | null; resultData: unknown };

async function outcomes(): Promise<Record<string, Outcome>> {
  const pick = (r: Outcome): Outcome => ({
    result: r.result,
    voidReason: r.voidReason,
    resultData: r.resultData,
  });
  const out: Record<string, Outcome> = {};
  for (const r of await realDb.select().from(schema.predictionOutcomes)) {
    out.prediction = pick(r);
  }
  for (const r of await realDb
    .select()
    .from(schema.palpiteOutcomes)
    .innerJoin(
      schema.palpites,
      eq(schema.palpites.id, schema.palpiteOutcomes.palpiteId),
    )) {
    out[r.palpites.type] = pick(r.palpite_outcomes);
  }
  for (const r of await realDb.select().from(schema.betLegOutcomes)) {
    out.bet = pick(r);
  }
  return out;
}

function installProvider(
  resultFor: (ref: FixtureRef) => NormalizedFixtureResult | undefined,
  events?: NormalizedFixtureEvents | Error,
) {
  const getFixtureResult = vi.fn(async (ref: FixtureRef) => resultFor(ref));
  const getFixtureEvents = vi.fn(async () => {
    if (events instanceof Error) throw events;
    return events;
  });
  __setSportsDataProviderForTesting({
    getFixtureResult,
    getFixtureEvents,
  } as unknown as SportsDataProvider);
  return { getFixtureResult, getFixtureEvents };
}

const voided = (voidReason: string): Outcome => ({
  result: "void",
  voidReason,
  resultData: null,
});

beforeAll(async () => {
  client = new PGlite();
  realDb = drizzle(client, { schema, casing: "snake_case" });
  await migrate(realDb, { migrationsFolder: "./db/migrations" });
  const [u] = await realDb
    .insert(schema.users)
    .values({ email: "run@example.com" })
    .returning();
  const [market] = await realDb
    .select()
    .from(schema.markets)
    .where(eq(schema.markets.key, "over_under"));
  const selections = await realDb
    .select()
    .from(schema.marketSelections)
    .where(eq(schema.marketSelections.marketId, market.id));
  ids.userId = u.id;
  ids.marketId = market.id;
  ids.over = selections.find((s) => s.key === "over")!.id;
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await realDb.delete(schema.betSlips);
  await realDb.delete(schema.palpiteSets);
  await realDb.delete(schema.predictions);
  await realDb.delete(schema.aiCalls);
  await realDb.delete(schema.matches);
});

afterEach(() => {
  __setSportsDataProviderForTesting(undefined);
  vi.restoreAllMocks();
});

describe("runSettlement (#690)", () => {
  it("fecha os três tipos com uma consulta só por jogo", async () => {
    await seedMatch();
    const { getFixtureResult, getFixtureEvents } = installProvider(() => ({
      status: "finished",
      regulationScore: { home: 2, away: 1 },
      halftimeScore: { home: 1, away: 0 },
    }));
    const run = await runSettlement(after(5 * HOUR));
    expect(getFixtureResult).toHaveBeenCalledTimes(1);
    expect(getFixtureEvents).not.toHaveBeenCalled();
    expect(run).toMatchObject({
      ok: true,
      run: { matches: 1, checked: 1, deferred: 0 },
      summary: { settled: 1 },
      palpiteSummary: { settled: 2 },
      userBetSummary: { settled: 1 },
    });
    const out = await outcomes();
    for (const o of Object.values(out)) expect(o.result).toBe("won");
    expect(Object.keys(out)).toHaveLength(4);
  });

  it("W.O. anula tudo, mesmo com o 3-0 que daria acerto", async () => {
    await seedMatch();
    installProvider(() => ({
      status: "finished",
      regulationScore: { home: 3, away: 0 },
      awarded: true,
    }));
    await runSettlement(after(5 * HOUR));
    expect(await outcomes()).toEqual({
      prediction: voided("walkover"),
      exact_score: voided("walkover"),
      first_to_score: voided("walkover"),
      bet: voided("walkover"),
    });
  });

  it("cancelado: espera 3 dias e anula", async () => {
    await seedMatch();
    installProvider(() => ({ status: "cancelled", regulationScore: null }));
    await runSettlement(after(2 * DAY));
    expect(await outcomes()).toEqual({});
    await runSettlement(after(3 * DAY));
    expect((await outcomes()).bet).toEqual(voided("cancelled"));
  });

  it("quem marcou primeiro nunca chegou: só essa linha é anulada, na segunda consulta", async () => {
    await seedMatch();
    installProvider(() => ({
      status: "finished",
      regulationScore: { home: 2, away: 1 },
      halftimeScore: { home: 1, away: 1 },
    }));
    // Primeira rodada depois de uma pane: o jogo já é velho, mas ninguém tinha perguntado.
    await runSettlement(after(30 * DAY));
    expect(await outcomes()).toMatchObject({
      prediction: { result: "won" },
      exact_score: { result: "won" },
      bet: { result: "won" },
    });
    expect((await outcomes()).first_to_score).toBeUndefined();

    await runSettlement(after(31 * DAY));
    expect((await outcomes()).first_to_score).toEqual(voided("no_data"));
  });

  it("dias de pane não contam: a primeira resposta depois dela não anula nada", async () => {
    await seedMatch();
    let down = true;
    installProvider(() => {
      if (down) throw new Error("fora do ar");
      return {
        status: "finished",
        regulationScore: { home: 2, away: 1 },
        halftimeScore: { home: 1, away: 1 },
      };
    });
    for (const day of [5, 7, 9]) await runSettlement(after(day * DAY));
    down = false;
    await runSettlement(after(10 * DAY));
    expect((await outcomes()).exact_score.result).toBe("won");
    expect((await outcomes()).first_to_score).toBeUndefined();
    await runSettlement(after(11 * DAY));
    expect((await outcomes()).first_to_score).toEqual(voided("no_data"));
  });

  it("eventos fora do ar esperam 30 dias, não 7", async () => {
    await seedMatch();
    installProvider(
      () => ({
        status: "finished",
        regulationScore: { home: 2, away: 1 },
        halftimeScore: { home: 1, away: 1 },
      }),
      new Error("HTTP 500"),
    );
    for (const day of [8, 9, 29]) await runSettlement(after(day * DAY));
    expect((await outcomes()).first_to_score).toBeUndefined();
    await runSettlement(after(30 * DAY));
    expect((await outcomes()).first_to_score).toEqual(voided("no_data"));
  });

  it("linha inválida também chega ao fim, em 30 dias", async () => {
    await seedMatch();
    await realDb.update(schema.betLegs).set({ params: { selection: "?" } as never });
    installProvider(() => ({
      status: "finished",
      regulationScore: { home: 2, away: 1 },
    }));
    for (const day of [10, 29]) await runSettlement(after(day * DAY));
    expect((await outcomes()).bet).toBeUndefined();
    await runSettlement(after(30 * DAY));
    expect((await outcomes()).bet).toEqual(voided("no_data"));
  });

  it("jogo que nunca teve resultado é anulado depois de 60 dias, na segunda consulta", async () => {
    await seedMatch();
    installProvider(() => undefined);
    await runSettlement(after(60 * DAY));
    expect(await outcomes()).toEqual({});
    // No mesmo dia não pergunta de novo.
    await runSettlement(after(60 * DAY + 3 * HOUR));
    expect(await outcomes()).toEqual({});
    await runSettlement(after(61 * DAY));
    expect((await outcomes()).prediction).toEqual(voided("no_result"));
  });

  it("um jogo com consulta que falha não segura os outros", async () => {
    await seedMatch("Bahia");
    await realDb
      .update(schema.matches)
      .set({ kickoffAt: after(24 * HOUR), league: "serie_a" });
    await seedMatch("CR Flamengo");
    installProvider((ref) => {
      if (ref.homeTeam === "Bahia") throw new Error("fora do ar");
      return { status: "finished", regulationScore: { home: 2, away: 0 } };
    });
    const run = await runSettlement(after(30 * HOUR));
    expect(run.summary).toMatchObject({ settled: 1, errors: 1 });
  });

  it("rodar de novo não muda nada", async () => {
    await seedMatch();
    installProvider(() => ({
      status: "finished",
      regulationScore: { home: 1, away: 0 },
    }));
    await runSettlement(after(5 * HOUR));
    const before = await outcomes();
    const again = await runSettlement(after(8 * HOUR));
    expect(again.run.matches).toBe(0);
    expect(await outcomes()).toEqual(before);
  });
});
