import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SupportedLeague } from "@/lib/providers/sports-data/leagues";
import { __setSportsDataProviderForTesting } from "@/lib/providers/sports-data";
import type {
  NormalizedFixture,
  SportsDataProvider,
} from "@/lib/providers/sports-data/types";
import { ensureUpcomingFixturesSynced } from "@/lib/sync/sync-upcoming-fixtures";
import { acquireSyncLock, releaseSyncLock } from "@/lib/sync/lock";

// Ligas ativas vêm do banco (league_settings, ADR 0050) — mockadas aqui com o seed
// de produção da migration 0047.
const ACTIVE_LEAGUES = vi.hoisted(
  () => ["brasileirao_a", "champions_league", "premier_league", "la_liga"] as const,
);
const getActiveLeaguesMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/queries/league-settings", () => ({
  getActiveLeagues: () => getActiveLeaguesMock(),
}));

// DB é mockado: o sync só deve persistir, não tocar Postgres real nos testes.
const upsertSpy = vi.fn();
vi.mock("@/lib/db/queries/matches", () => ({
  upsertMatchesFromProvider: (fixtures: NormalizedFixture[]) =>
    upsertSpy(fixtures),
}));

// Jogo remarcado (lib/sync/rescheduled-fixtures.ts): coberto nos próprios testes; aqui
// só a ordem (antes do upsert) e que uma falha não segura o sync.
const reconcileSpy = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sync/rescheduled-fixtures", () => ({
  reconcileRescheduledFixtures: (fixtures: NormalizedFixture[]) =>
    reconcileSpy(fixtures),
}));

// Índice do portão dos crons (#680, ADR 0074): carimbo cai antes de gravar kickoff e
// volta no rebuild do fim.
const indexOrder = vi.hoisted(() => [] as string[]);
const invalidateSpy = vi.hoisted(() => vi.fn());
const refreshSpy = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sync/analyzed-kickoffs", () => ({
  invalidateAnalyzedKickoffs: async () => {
    indexOrder.push("invalidate");
    await invalidateSpy();
  },
  refreshAnalyzedKickoffs: async () => {
    indexOrder.push("refresh");
    await refreshSpy();
  },
}));

// Lock mockado: simula a semântica check-and-set (1º acquire vence, próximos
// no-mesmo-"lock" falham) sem KV nem in-memory store real. `force` sempre vence.
// Estado de lock compartilhado pelo mock — via vi.hoisted pra ser inicializado
// ANTES do factory hoisted de vi.mock, e externo (não closure-local) pra que
// `beforeEach` possa zerá-lo.
const lockState = vi.hoisted(() => ({ held: false }));
vi.mock("@/lib/sync/lock", () => ({
  acquireSyncLock: vi.fn(async (opts?: { force?: boolean; ttlMs?: number }) => {
    if (opts?.force) {
      lockState.held = true;
      return true;
    }
    if (lockState.held) return false;
    lockState.held = true;
    return true;
  }),
  releaseSyncLock: vi.fn(async () => {
    lockState.held = false;
  }),
}));

const acquireMock = vi.mocked(acquireSyncLock);
const releaseMock = vi.mocked(releaseSyncLock);

function makeProvider(overrides?: {
  getFixturesBySeason?: ReturnType<typeof vi.fn>;
  getFixturesByDate?: ReturnType<typeof vi.fn>;
}): SportsDataProvider {
  return {
    capabilities: {
      name: "test",
      supportsInjuries: true,
      supportsLineups: true,
      supportedLeagues: new Set<SupportedLeague>([
        "brasileirao_a",
        "champions_league",
        "world_cup",
        "premier_league",
        "la_liga",
      ]),
    },
    getFixturesByDate: (overrides?.getFixturesByDate ??
      vi.fn().mockResolvedValue([])) as never,
    getFixturesBySeason: (overrides?.getFixturesBySeason ??
      vi.fn().mockResolvedValue([])) as never,
    getFixtureByMatch: vi.fn() as never,
    getFixtureResult: vi.fn() as never,
    getFixtureEvents: vi.fn() as never,
    getH2H: vi.fn() as never,
    getStandings: vi.fn() as never,
    getInjuriesByFixture: vi.fn() as never,
    getInjuriesByTeam: vi.fn() as never,
    getLineups: vi.fn() as never,
    getTeamForm: vi.fn() as never,
  };
}

describe("ensureUpcomingFixturesSynced", () => {
  beforeEach(() => {
    upsertSpy.mockClear();
    reconcileSpy.mockReset();
    reconcileSpy.mockResolvedValue({ rekey: [], supersede: [] });
    acquireMock.mockClear();
    releaseMock.mockClear();
    lockState.held = false;
    getActiveLeaguesMock.mockReset();
    getActiveLeaguesMock.mockResolvedValue([...ACTIVE_LEAGUES]);
    indexOrder.length = 0;
    invalidateSpy.mockClear();
    refreshSpy.mockClear();
  });

  afterEach(() => {
    __setSportsDataProviderForTesting(undefined);
  });

  it("busca a temporada inteira de cada liga ativa numa chamada por liga", async () => {
    const getFixturesBySeason = vi.fn().mockResolvedValue([]);
    const getFixturesByDate = vi.fn().mockResolvedValue([]);
    __setSportsDataProviderForTesting(
      makeProvider({ getFixturesBySeason, getFixturesByDate }),
    );

    await ensureUpcomingFixturesSynced();

    // Uma chamada de getFixturesBySeason por liga ativa — sem laço de dias.
    expect(getFixturesBySeason).toHaveBeenCalledTimes(ACTIVE_LEAGUES.length);
    const leaguesRequested = getFixturesBySeason.mock.calls.map(
      ([league]) => league,
    );
    expect(new Set(leaguesRequested)).toEqual(new Set(ACTIVE_LEAGUES));
    // Sync competição-inteira não usa o fetch por dia-calendário.
    expect(getFixturesByDate).not.toHaveBeenCalled();
  });

  it("sincroniza só ligas ativas (Brasileirão + Champions + Premier League + La Liga), nunca a Copa encerrada (#491)", async () => {
    const getFixturesBySeason = vi.fn().mockResolvedValue([]);
    __setSportsDataProviderForTesting(makeProvider({ getFixturesBySeason }));

    await ensureUpcomingFixturesSynced();

    const leaguesRequested = getFixturesBySeason.mock.calls.map(
      ([league]) => league,
    );
    expect(new Set(leaguesRequested)).toEqual(
      new Set(["brasileirao_a", "champions_league", "premier_league", "la_liga"]),
    );
    expect(leaguesRequested).not.toContain("world_cup");
    expect(leaguesRequested).not.toContain("serie_a");
  });

  it("lê as ligas ativas do banco a cada run (toggle no admin vale sem deploy)", async () => {
    const getFixturesBySeason = vi.fn().mockResolvedValue([]);
    __setSportsDataProviderForTesting(makeProvider({ getFixturesBySeason }));
    getActiveLeaguesMock.mockResolvedValue(["world_cup"]);

    await ensureUpcomingFixturesSynced();

    expect(getActiveLeaguesMock).toHaveBeenCalledTimes(1);
    expect(getFixturesBySeason.mock.calls.map(([l]) => l)).toEqual(["world_cup"]);
  });

  it("opts.leagues injeta a lista e pula a leitura do banco", async () => {
    const getFixturesBySeason = vi.fn().mockResolvedValue([]);
    __setSportsDataProviderForTesting(makeProvider({ getFixturesBySeason }));

    await ensureUpcomingFixturesSynced({ leagues: ["la_liga"] });

    expect(getActiveLeaguesMock).not.toHaveBeenCalled();
    expect(getFixturesBySeason.mock.calls.map(([l]) => l)).toEqual(["la_liga"]);
  });

  it("grava cada liga em separado, uma por vez (achado 28)", async () => {
    const bsa = { id: "bsa-1" } as unknown as NormalizedFixture;
    const ucl = { id: "ucl-1" } as unknown as NormalizedFixture;
    const epl = { id: "epl-1" } as unknown as NormalizedFixture;
    const lal = { id: "lal-1" } as unknown as NormalizedFixture;
    const byLeague: Record<string, NormalizedFixture[]> = {
      brasileirao_a: [bsa],
      champions_league: [ucl],
      premier_league: [epl],
      la_liga: [lal],
    };
    const getFixturesBySeason = vi.fn((league: string) =>
      Promise.resolve(byLeague[league] ?? []),
    );
    __setSportsDataProviderForTesting(makeProvider({ getFixturesBySeason }));

    await ensureUpcomingFixturesSynced();

    expect(upsertSpy.mock.calls.map(([f]) => f)).toEqual([[bsa], [ucl], [epl], [lal]]);
  });

  it("acerta jogo remarcado antes do upsert, com as mesmas fixtures", async () => {
    const bsa = { id: "bsa-1", league: "brasileirao_a" } as unknown as NormalizedFixture;
    const getFixturesBySeason = vi.fn((league: string) =>
      Promise.resolve(league === "brasileirao_a" ? [bsa] : []),
    );
    __setSportsDataProviderForTesting(makeProvider({ getFixturesBySeason }));
    const order: string[] = [];
    reconcileSpy.mockImplementation(async () => {
      order.push("reconcile");
      return { rekey: [], supersede: [] };
    });
    upsertSpy.mockImplementation(async () => {
      order.push("upsert");
    });

    await ensureUpcomingFixturesSynced({ leagues: ["brasileirao_a"] });

    expect(reconcileSpy).toHaveBeenCalledWith([bsa]);
    expect(order).toEqual(["reconcile", "upsert"]);
    upsertSpy.mockReset();
  });

  it("derruba o carimbo do índice antes de gravar kickoff e reconstrói depois do upsert (#680)", async () => {
    __setSportsDataProviderForTesting(makeProvider());
    reconcileSpy.mockImplementation(async () => {
      indexOrder.push("reconcile");
      return { rekey: [], supersede: [] };
    });
    upsertSpy.mockImplementation(async () => {
      indexOrder.push("upsert");
    });

    await ensureUpcomingFixturesSynced({ leagues: ["brasileirao_a", "la_liga"] });

    // Um carimbo derrubado e um rebuild por rodada, não por liga.
    expect(indexOrder).toEqual([
      "invalidate",
      "reconcile",
      "upsert",
      "reconcile",
      "upsert",
      "refresh",
    ]);
    upsertSpy.mockReset();
  });

  it("banco fora deixa o carimbo derrubado, sem rebuild (portão em null)", async () => {
    __setSportsDataProviderForTesting(makeProvider());
    upsertSpy.mockImplementation(() => {
      throw new Error("db down");
    });

    await expect(ensureUpcomingFixturesSynced()).rejects.toThrow("db down");
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    expect(refreshSpy).not.toHaveBeenCalled();
    upsertSpy.mockReset();
  });

  it("falha no acerto de remarcados não segura o upsert", async () => {
    const getFixturesBySeason = vi.fn().mockResolvedValue([]);
    __setSportsDataProviderForTesting(makeProvider({ getFixturesBySeason }));
    reconcileSpy.mockRejectedValue(new Error("db down"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await ensureUpcomingFixturesSynced();

    expect(upsertSpy).toHaveBeenCalledTimes(ACTIVE_LEAGUES.length);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("reschedule_reconcile_failed"),
    );
    errorSpy.mockRestore();
  });

  it("não roda (no-op) quando o lock não é adquirido", async () => {
    const getFixturesBySeason = vi.fn().mockResolvedValue([]);
    __setSportsDataProviderForTesting(makeProvider({ getFixturesBySeason }));

    // 1º acquire vence; 2º falha o lock → no-op.
    await ensureUpcomingFixturesSynced();
    await ensureUpcomingFixturesSynced();

    expect(getFixturesBySeason).toHaveBeenCalledTimes(ACTIVE_LEAGUES.length);
    expect(upsertSpy).toHaveBeenCalledTimes(ACTIVE_LEAGUES.length);
  });

  it("o lock evita um segundo sync concorrente (stampede)", async () => {
    const getFixturesBySeason = vi.fn().mockResolvedValue([]);
    __setSportsDataProviderForTesting(makeProvider({ getFixturesBySeason }));

    await ensureUpcomingFixturesSynced();
    // Segundo request enquanto o lock ainda está válido: no-op.
    await ensureUpcomingFixturesSynced();

    expect(getFixturesBySeason).toHaveBeenCalledTimes(ACTIVE_LEAGUES.length);
    expect(upsertSpy).toHaveBeenCalledTimes(ACTIVE_LEAGUES.length);
  });

  it("force:true roda MESMO com o lock já segurado (cron)", async () => {
    const getFixturesBySeason = vi.fn().mockResolvedValue([]);
    __setSportsDataProviderForTesting(makeProvider({ getFixturesBySeason }));

    await ensureUpcomingFixturesSynced(); // segura o lock
    await ensureUpcomingFixturesSynced({ force: true }); // bypassa e roda

    // Duas rodadas completas: 2 chamadas e 2 upserts por liga.
    expect(getFixturesBySeason).toHaveBeenCalledTimes(
      ACTIVE_LEAGUES.length * 2,
    );
    expect(upsertSpy).toHaveBeenCalledTimes(ACTIVE_LEAGUES.length * 2);
    expect(acquireMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ force: true }),
    );
  });

  it("liga que falha não segura as outras, aparece no resultado e mantém o lock", async () => {
    const bsa = { id: "bsa-1" } as unknown as NormalizedFixture;
    const getFixturesBySeason = vi.fn(async (league: string) => {
      if (league !== "brasileirao_a") throw new Error("provider boom");
      return [bsa];
    });
    __setSportsDataProviderForTesting(makeProvider({ getFixturesBySeason }));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const results = await ensureUpcomingFixturesSynced({
      leagues: ["copa_libertadores", "brasileirao_a"],
    });

    expect(results).toEqual([
      {
        league: "copa_libertadores",
        status: "failed",
        stage: "fetch",
        message: "provider boom",
      },
      { league: "brasileirao_a", status: "synced", fixtures: 1 },
    ]);
    expect(upsertSpy.mock.calls).toEqual([[[bsa]]]);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(releaseMock).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("todas as ligas falham: lança e encurta o lock, em vez de dizer que deu certo (achado 5)", async () => {
    const getFixturesBySeason = vi
      .fn()
      .mockRejectedValue(new Error("provider boom"));
    __setSportsDataProviderForTesting(makeProvider({ getFixturesBySeason }));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(ensureUpcomingFixturesSynced()).rejects.toThrow("provider boom");

    expect(upsertSpy).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();
    // Nem 7 h travado nem um sync inteiro por visita enquanto os provedores estão fora.
    expect(releaseMock).not.toHaveBeenCalled();
    expect(acquireMock).toHaveBeenLastCalledWith({ force: true, ttlMs: 10 * 60_000 });
    errorSpy.mockRestore();
  });

  it("liga pronta já está gravada enquanto outra ainda não respondeu (achado 28)", async () => {
    const bsa = { id: "bsa-1" } as unknown as NormalizedFixture;
    let releaseSlow: (f: NormalizedFixture[]) => void = () => {};
    const getFixturesBySeason = vi.fn((league: string) =>
      league === "brasileirao_a"
        ? Promise.resolve([bsa])
        : new Promise<NormalizedFixture[]>((resolve) => {
            releaseSlow = resolve;
          }),
    );
    __setSportsDataProviderForTesting(makeProvider({ getFixturesBySeason }));

    const run = ensureUpcomingFixturesSynced({
      leagues: ["la_liga", "brasileirao_a"],
    });
    // A função poderia ser cortada aqui: o Brasileirão não se perde.
    await vi.waitFor(() => expect(upsertSpy).toHaveBeenCalledWith([bsa]));
    expect(refreshSpy).not.toHaveBeenCalled();

    releaseSlow([]);
    await run;
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });

  it("erro do Drizzle: guarda o motivo do banco, não o SQL com os parâmetros", async () => {
    __setSportsDataProviderForTesting(makeProvider());
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    upsertSpy.mockImplementationOnce(() => {
      throw new Error(`Failed query: insert\nparams: ${"x".repeat(100_000)}`, {
        cause: Object.assign(new Error("connection refused"), { code: "08006" }),
      });
    });

    const results = await ensureUpcomingFixturesSynced({
      leagues: ["la_liga", "brasileirao_a"],
    });

    expect(results?.[0]).toMatchObject({ stage: "write", message: "connection refused" });
    errorSpy.mockRestore();
  });

  it("falha de gravação de uma liga não perde as outras", async () => {
    __setSportsDataProviderForTesting(makeProvider());
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    upsertSpy.mockImplementationOnce(() => {
      throw new Error("db hiccup");
    });

    const results = await ensureUpcomingFixturesSynced({
      leagues: ["la_liga", "brasileirao_a"],
    });

    expect(results?.map((r) => r.status)).toEqual(["failed", "synced"]);
    expect(upsertSpy).toHaveBeenCalledTimes(2);
    errorSpy.mockRestore();
  });

  it("libera o lock e relança quando a leitura das ligas ativas falha", async () => {
    getActiveLeaguesMock.mockRejectedValue(new Error("db down"));

    await expect(ensureUpcomingFixturesSynced()).rejects.toThrow("db down");
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });
});
