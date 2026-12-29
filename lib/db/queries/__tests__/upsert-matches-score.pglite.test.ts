// @vitest-environment node
//
// Placar já jogado contra Postgres real (#690): o sync corrige placar, mas não troca um
// jogo que aconteceu por um W.O. posterior nem por um placar vazio.
import { PGlite } from "@electric-sql/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import * as schema from "@/db/schema";
import type { NormalizedFixture } from "@/lib/providers/sports-data/types";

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

import {
  markMatchResultAnswered,
  markMatchResultChecked,
  rekeyMatch,
  upsertMatchesFromProvider,
} from "@/lib/db/queries/matches";

const KICKOFF = "2026-11-01T19:00:00.000Z";

function fixture(over: Partial<NormalizedFixture> = {}): NormalizedFixture {
  return {
    id: "x",
    league: "brasileirao_a",
    kickoffAt: KICKOFF,
    kickoffTimestampMs: Date.parse(KICKOFF),
    homeTeam: "SE Palmeiras",
    awayTeam: "CR Flamengo",
    status: "finished",
    score: { home: 2, away: 1 },
    ...over,
  };
}

async function stored() {
  const [row] = await realDb.select().from(schema.matches);
  return {
    status: row.status,
    score: [row.homeScore, row.awayScore],
    awarded: row.awarded,
  };
}

beforeAll(async () => {
  client = new PGlite();
  realDb = drizzle(client, { schema, casing: "snake_case" });
  await migrate(realDb, { migrationsFolder: "./db/migrations" });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await realDb.delete(schema.matches);
});

describe("upsertMatchesFromProvider — placar jogado (#690)", () => {
  it("correção de placar passa (o 7-6 dos pênaltis vira 1-1)", async () => {
    await upsertMatchesFromProvider([fixture({ score: { home: 7, away: 6 } })]);
    await upsertMatchesFromProvider([fixture({ score: { home: 1, away: 1 } })]);
    expect(await stored()).toEqual({
      status: "finished",
      score: [1, 1],
      awarded: false,
    });
  });

  it.each([
    ["W.O. depois do jogo", { score: { home: 3, away: 0 }, awarded: true }],
    ["placar vazio", { score: { home: null, away: null } }],
  ])("%s não apaga o que foi jogado", async (_name, later) => {
    await upsertMatchesFromProvider([fixture()]);
    await upsertMatchesFromProvider([fixture(later)]);
    expect(await stored()).toEqual({
      status: "finished",
      score: [2, 1],
      awarded: false,
    });
  });

  it("W.O. de jogo que não aconteceu fica marcado, e o jogo pode ser remarcado", async () => {
    await upsertMatchesFromProvider([
      fixture({ status: "scheduled", score: { home: null, away: null } }),
    ]);
    await upsertMatchesFromProvider([
      fixture({ score: { home: 3, away: 0 }, awarded: true }),
    ]);
    expect(await stored()).toMatchObject({ score: [3, 0], awarded: true });
    await upsertMatchesFromProvider([
      fixture({ status: "scheduled", score: { home: null, away: null } }),
    ]);
    expect(await stored()).toEqual({
      status: "scheduled",
      score: [null, null],
      awarded: false,
    });
  });

  it("3-0 de W.O. gravado como jogo normal ganha a marca no sync seguinte", async () => {
    const walkover = { score: { home: 3, away: 0 } };
    await upsertMatchesFromProvider([fixture(walkover)]);
    await upsertMatchesFromProvider([fixture({ ...walkover, awarded: true })]);
    expect(await stored()).toMatchObject({ score: [3, 0], awarded: true });
    // Provider reserva sem a marca, e o principal de volta.
    await upsertMatchesFromProvider([fixture(walkover)]);
    await upsertMatchesFromProvider([fixture({ ...walkover, awarded: true })]);
    expect(await stored()).toMatchObject({ score: [3, 0], awarded: true });
  });

  it("remarcar zera a última consulta de resultado", async () => {
    await upsertMatchesFromProvider([fixture()]);
    const [{ id }] = await realDb.select().from(schema.matches);
    await markMatchResultChecked(id, new Date());
    await markMatchResultAnswered(id, new Date());
    await rekeyMatch({ id, externalId: "novo", kickoffAt: new Date() });
    const [row] = await realDb.select().from(schema.matches);
    expect(row.resultCheckedAt).toBeNull();
    expect(row.resultAnsweredAt).toBeNull();
  });
});
