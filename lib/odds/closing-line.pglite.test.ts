// @vitest-environment node
//
// Regressão da captura de fechamento, ponta a ponta: cron (`captureClosingLines`) →
// `ensureOddsSnapshotsFresh` → Postgres REAL (pglite) → leitura do CLV
// (`getClosingSnapshotsForPredictions`). Só a rede é mockada. O que se prova aqui é o
// encaixe entre a cadência do cron (30 min, com segundos de atraso), a validade da
// captura e a janela de leitura [KO−40min, KO]: cada peça sozinha estava certa e o
// conjunto perdia o fechamento em ~1/3 dos jogos.
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import * as schema from "@/db/schema";
import type { OddsApiEventOdds } from "@/lib/providers/odds-api-schemas";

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
    }
  ),
}));

const getOddsForSport = vi.fn<() => Promise<OddsApiEventOdds[]>>();
vi.mock("@/lib/providers/odds-api", () => ({
  getOddsForSport: () => getOddsForSport(),
  getEventsForSport: vi.fn(),
  getOddsForEvent: vi.fn(),
  getLastOddsApiQuota: () => null,
}));
vi.mock("@/lib/db/queries/ai-config", () => ({
  getEnableClvCapture: async () => true,
}));
// Sem KV: caminho direto no Postgres.
vi.mock("@/lib/sync/analyzed-kickoffs", () => ({
  hasAnalyzedKickoffBetween: async () => null,
}));

import { getClosingSnapshotsForPredictions } from "@/lib/db/queries/clv-snapshots";
import { captureClosingLines } from "@/lib/odds/closing-line";
import { ensureOddsSnapshotsFresh } from "@/lib/odds/fetch-and-snapshot";

const MIN = 60_000;
const HOME = "CR Flamengo";
const AWAY = "Fluminense FC";
// Hora cheia de amanhã: futuro em relação ao relógio real e dentro dos 7 dias.
const HOUR = new Date(Date.now() + 24 * 60 * MIN);
HOUR.setUTCMinutes(0, 0, 0);

const ids = {} as {
  userId: string;
  aiCallId: string;
  marketId: string;
  over: string;
};
let seq = 0;
let events: OddsApiEventOdds[] = [];

beforeAll(async () => {
  client = new PGlite();
  realDb = drizzle(client, { schema, casing: "snake_case" });
  await migrate(realDb, { migrationsFolder: "./db/migrations" });

  const [ou] = await realDb
    .select({ id: schema.markets.id })
    .from(schema.markets)
    .where(eq(schema.markets.key, "over_under"));
  ids.marketId = ou.id;
  const selections = await realDb
    .select({
      id: schema.marketSelections.id,
      key: schema.marketSelections.key,
    })
    .from(schema.marketSelections)
    .where(eq(schema.marketSelections.marketId, ou.id));
  ids.over = selections.find((s) => s.key === "over")!.id;
  const [user] = await realDb
    .insert(schema.users)
    .values({ email: "closing@example.com" })
    .returning({ id: schema.users.id });
  ids.userId = user.id;
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  getOddsForSport.mockReset();
  events = [];
  await realDb.delete(schema.selectionOddsSnapshots);
  await realDb.delete(schema.predictions);
  await realDb.delete(schema.aiCalls);
  await realDb.delete(schema.matches);
});

function totalsEvent(
  home: string,
  away: string,
  kickoffAt: Date
): OddsApiEventOdds {
  const at = kickoffAt.toISOString();
  return {
    id: `evt-${home}`,
    sport_key: "soccer_brazil_campeonato",
    commence_time: at,
    home_team: home,
    away_team: away,
    bookmakers: [
      {
        key: "pinnacle",
        title: "Pinnacle",
        last_update: at,
        markets: [
          {
            key: "totals",
            last_update: at,
            outcomes: [
              { name: "Over", price: 1.9, point: 2.5 },
              { name: "Under", price: 1.95, point: 2.5 },
            ],
          },
        ],
      },
    ],
  };
}

async function analyzedMatch(kickoffAt: Date, home = HOME, away = AWAY) {
  const [match] = await realDb
    .insert(schema.matches)
    .values({
      externalId: `ext-closing-${seq++}`,
      league: "brasileirao_a",
      homeTeam: home,
      awayTeam: away,
      kickoffAt,
    })
    .returning();
  const [ai] = await realDb
    .insert(schema.aiCalls)
    .values({
      userId: ids.userId,
      matchId: match.id,
      model: "m",
      promptVersion: "over_under_v1",
      inputPayload: {},
      outputPayload: {},
      inputTokens: 1,
      outputTokens: 1,
      latencyMs: 1,
      costUsd: "0.000001",
    })
    .returning({ id: schema.aiCalls.id });
  await realDb.insert(schema.predictions).values({
    matchId: match.id,
    userId: ids.userId,
    aiCallId: ai.id,
    marketId: ids.marketId,
    selectionId: ids.over,
    recommendation: "over",
    confidencePct: "55.00",
    rationale: "r",
    keyFactors: ["f"],
    modelVersion: "m",
    promptVersion: "over_under_v1",
  });
  events.push(totalsEvent(home, away, kickoffAt));
  getOddsForSport.mockResolvedValue([...events]);
  return match;
}

async function closingOf(matchId: string) {
  const map = await getClosingSnapshotsForPredictions([
    {
      predictionId: "p",
      matchId,
      marketId: ids.marketId,
      selectionId: ids.over,
      line: 2.5,
    },
  ]);
  return map.get("p");
}

// Runs de :00 e :30 nas 2 h até o apito, cada um com o atraso (s) da vez.
async function runCronUntil(kickoffAt: Date, delaysSec: readonly number[]) {
  let i = 0;
  for (
    let t = HOUR.getTime() - 2 * 60 * MIN;
    t < kickoffAt.getTime();
    t += 30 * MIN
  ) {
    const now = new Date(t + delaysSec[i++ % delaysSec.length] * 1000);
    await captureClosingLines({ now });
  }
}

// O pior caso é um run atrasado seguido de um pontual: a captura do primeiro ainda não
// fez 30 min quando o segundo roda. As duas ordens cobrem os dois encaixes.
const DELAYS = {
  "pontual, atrasado": [2, 50],
  "atrasado, pontual": [50, 2],
  constante: [10],
};

describe("captureClosingLines — todo jogo analisado tem captura na janela de fechamento", () => {
  for (const [name, delays] of Object.entries(DELAYS)) {
    it.each([0, 5, 10, 15, 20, 25, 30, 40, 45, 55])(
      `apito em :%i, atraso ${name}`,
      async (minute) => {
        const kickoffAt = new Date(HOUR.getTime() + minute * MIN);
        const match = await analyzedMatch(kickoffAt);

        await runCronUntil(kickoffAt, delays);

        const closing = await closingOf(match.id);
        expect(closing).toBeDefined();
        // A de fechamento é a do último run, não uma mais velha da mesma janela.
        expect(
          kickoffAt.getTime() - closing!.capturedAt.getTime()
        ).toBeLessThanOrEqual((minute % 30 || 30) * MIN);
        // Uma captura cedo (reconferência com a escalação) e uma de fechamento.
        expect(getOddsForSport.mock.calls.length).toBeLessThanOrEqual(2);
      }
    );
  }

  it("visita à página em KO−45min não faz o cron pular o fechamento", async () => {
    const match = await analyzedMatch(HOUR);
    await ensureOddsSnapshotsFresh(match, {
      now: new Date(HOUR.getTime() - 45 * MIN),
    });

    await captureClosingLines({
      now: new Date(HOUR.getTime() - 30 * MIN + 5_000),
    });

    expect(await closingOf(match.id)).toBeDefined();
  });

  it("captura que já serve de fechamento é reusada, sem crédito novo", async () => {
    const match = await analyzedMatch(HOUR);
    await ensureOddsSnapshotsFresh(match, {
      now: new Date(HOUR.getTime() - 38 * MIN),
    });

    await captureClosingLines({ now: new Date(HOUR.getTime() - 5 * MIN) });

    expect(getOddsForSport).toHaveBeenCalledTimes(1);
    expect(await closingOf(match.id)).toBeDefined();
  });

  it("jogos da mesma liga no mesmo horário dividem as buscas", async () => {
    const a = await analyzedMatch(HOUR);
    const b = await analyzedMatch(HOUR, "Santos FC", "Grêmio");

    await runCronUntil(HOUR, [2, 50]);

    expect(await closingOf(a.id)).toBeDefined();
    expect(await closingOf(b.id)).toBeDefined();
    expect(getOddsForSport).toHaveBeenCalledTimes(2);
  });

  it("horários escalonados na mesma liga: cada um tem o próprio fechamento", async () => {
    const later = new Date(HOUR.getTime() + 30 * MIN);
    const a = await analyzedMatch(HOUR);
    const b = await analyzedMatch(later, "Santos FC", "Grêmio");

    await runCronUntil(later, [2, 50]);

    expect(await closingOf(a.id)).toBeDefined();
    expect(await closingOf(b.id)).toBeDefined();
    expect(getOddsForSport.mock.calls.length).toBeLessThanOrEqual(3);
  });
});
