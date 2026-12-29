import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FixtureRef, SportsDataProvider } from "@/lib/providers/sports-data/types";

// A cascata com os adapters DE VERDADE e só o `fetch` trocado (review 2026-12, achados
// 4 e 5): os testes de fallback-provider.test.ts usam providers falsos que já lançam o
// erro certo, então não viam quando o adapter lançava o errado e a reserva ficava parada.

type Responder = (url: URL) => Response | Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

const RESERVE_MATCH = {
  id: 1,
  utcDate: "2026-12-02T22:00:00Z",
  status: "FINISHED",
  homeTeam: { id: 1769, name: "SE Palmeiras" },
  awayTeam: { id: 1783, name: "CR Flamengo" },
  score: { fullTime: { home: 2, away: 1 } },
};

// Payload real de produção (logs de 2026-12-29).
const PLAN_ERROR = {
  get: "fixtures",
  errors: {
    plan: "Free plans do not have access to this season, try from 2022 to 2024.",
  },
  results: 0,
  response: [],
};

const EMPTY_OK = {
  get: "fixtures",
  parameters: {},
  errors: [],
  results: 0,
  paging: { current: 1, total: 1 },
  response: [],
};

let calls: { primary: URL[]; reserve: URL[] };

function stubFetch(primary: Responder, reserve?: Responder): void {
  calls = { primary: [], reserve: [] };
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    if (url.hostname.includes("football-data.org")) {
      calls.reserve.push(url);
      return (reserve ?? (() => json({ matches: [RESERVE_MATCH] })))(url);
    }
    calls.primary.push(url);
    return primary(url);
  });
}

// Módulos novos a cada teste: throttle, cache e bloqueio da API-Football são por processo.
async function loadProvider(): Promise<SportsDataProvider> {
  const { getSportsDataProvider } = await import("@/lib/providers/sports-data");
  return getSportsDataProvider();
}

// Anda o relógio enquanto a chamada espera as novas tentativas.
async function settle<T>(work: Promise<T>): Promise<T> {
  let done = false;
  const tracked = work.finally(() => {
    done = true;
  });
  tracked.catch(() => undefined);
  for (let i = 0; i < 120 && !done; i++) await vi.advanceTimersByTimeAsync(500);
  return tracked;
}

const ref: FixtureRef = {
  league: "brasileirao_a",
  kickoffAt: "2026-12-02T22:00:00.000Z",
  homeTeam: "SE Palmeiras",
  awayTeam: "CR Flamengo",
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
  vi.stubEnv("API_FOOTBALL_KEY", "k1");
  vi.stubEnv("FOOTBALL_DATA_ORG_API_KEY", "k2");
  vi.stubEnv("SPORTS_DATA_PRIMARY", "");
  vi.stubEnv("SPORTS_DATA_FALLBACK", "");
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("a reserva assume quando a API-Football não atende", () => {
  const cases: { name: string; setup: () => void }[] = [
    {
      name: "erro de rede",
      setup: () =>
        stubFetch(() => {
          throw new TypeError("fetch failed");
        }),
    },
    {
      name: "chave ausente",
      setup: () => {
        vi.stubEnv("API_FOOTBALL_KEY", "");
        stubFetch(() => json({ response: [] }));
      },
    },
    { name: "HTTP 401", setup: () => stubFetch(() => json({}, 401)) },
    { name: "HTTP 403", setup: () => stubFetch(() => json({}, 403)) },
    { name: "HTTP 500", setup: () => stubFetch(() => json({}, 500)) },
    { name: "plano vencido", setup: () => stubFetch(() => json(PLAN_ERROR)) },
  ];

  it.each(cases)("$name: temporada", async ({ setup }) => {
    setup();
    const provider = await loadProvider();
    const fixtures = await settle(provider.getFixturesBySeason("brasileirao_a"));
    expect(fixtures).toHaveLength(1);
    expect(fixtures[0]!.score).toEqual({ home: 2, away: 1 });
  });

  it.each(cases)("$name: resultado e forma", async ({ setup }) => {
    setup();
    const provider = await loadProvider();
    const result = await settle(provider.getFixtureResult(ref));
    expect(result?.regulationScore).toEqual({ home: 2, away: 1 });
    const form = await settle(provider.getTeamForm("SE Palmeiras", "brasileirao_a", 5));
    expect(form).toHaveLength(1);
  });

  it.each([
    ["erro de rede", () => { throw new TypeError("fetch failed"); }],
    ["HTTP 403", () => json({}, 403)],
    ["token inválido (400)", () => json({ message: "Your API token is invalid.", errorCode: 400 }, 400)],
  ] as [string, Responder][])("com o football-data.org de primário, %s passa pra API-Football", async (_name, reserve) => {
    vi.stubEnv("SPORTS_DATA_PRIMARY", "football-data-org");
    vi.stubEnv("SPORTS_DATA_FALLBACK", "api-football");
    stubFetch(() => json(EMPTY_OK), reserve);
    const provider = await loadProvider();
    await expect(settle(provider.getFixturesBySeason("brasileirao_a"))).resolves.toEqual([]);
    expect(calls.primary).toHaveLength(1);
  });

  it("404 continua sem cascata: é pedido errado, não provedor fora", async () => {
    stubFetch(() => json({}, 404));
    const provider = await loadProvider();
    await expect(
      settle(provider.getFixturesBySeason("brasileirao_a")),
    ).rejects.toMatchObject({ name: "SportsDataNotFoundError" });
    expect(calls.reserve).toHaveLength(0);
  });

  it("com as duas fora, o erro diz provedor indisponível (desfalques degradam em vez de derrubar a análise)", async () => {
    const { getAbsencesProvider } = await import("@/lib/providers/absences");
    stubFetch(() => json({}, 403));
    await expect(
      settle(getAbsencesProvider().getAbsencesByFixture(ref)),
    ).rejects.toMatchObject({ name: "SportsDataTransientError" });
  });
});

describe("plano ou conta sem acesso: não insiste (achado 5)", () => {
  it("plano vencido: a 2ª liga da mesma temporada nem sai pra API-Football", async () => {
    stubFetch(() => json(PLAN_ERROR));
    const provider = await loadProvider();
    await settle(provider.getFixturesBySeason("premier_league"));
    await settle(provider.getFixturesBySeason("brasileirao_a"));
    await settle(provider.getFixturesBySeason("la_liga"));
    expect(calls.primary).toHaveLength(1);
    expect(calls.reserve).toHaveLength(3);
  });

  it("em paralelo, como no sync: quem está na fila desiste assim que a recusa chega", async () => {
    stubFetch(() => json(PLAN_ERROR));
    const provider = await loadProvider();
    const leagues = [
      "brasileirao_a",
      "champions_league",
      "serie_a",
      "bundesliga",
      "ligue_1",
      "premier_league",
      "la_liga",
      "copa_libertadores",
      "copa_sudamericana",
      "world_cup",
    ] as const;
    const start = Date.now();
    await settle(
      Promise.allSettled(leagues.map((l) => provider.getFixturesBySeason(l, 2026))),
    );
    // Concorrência 2: só saem as que já estavam em voo, e ninguém espera a janela de 60 s.
    expect(calls.primary.length).toBeLessThanOrEqual(4);
    expect(calls.reserve).toHaveLength(8); // as copas não têm reserva
    expect(Date.now() - start).toBeLessThan(5_000);
  });

  it("bloqueio do plano é por temporada: a que o plano cobre segue na API-Football", async () => {
    stubFetch((url) =>
      url.searchParams.get("season") === "2024"
        ? json(EMPTY_OK)
        : json(PLAN_ERROR),
    );
    const provider = await loadProvider();
    await settle(provider.getFixturesBySeason("brasileirao_a", 2026));
    await settle(provider.getFixturesBySeason("brasileirao_a", 2024));
    expect(calls.primary).toHaveLength(2);
    expect(calls.reserve).toHaveLength(1);
  });

  it.each([
    ["401", () => json({}, 401)],
    ["conta suspensa", () => json({ errors: { access: "Your account is suspended" } })],
    ["cota do dia", () => json({ errors: { requests: "You have reached the request limit for the day" } })],
  ])("%s: vale pra qualquer chamada", async (_name, respond) => {
    stubFetch(respond);
    const provider = await loadProvider();
    await settle(provider.getFixturesBySeason("brasileirao_a"));
    await settle(provider.getStandings("brasileirao_a").catch(() => undefined));
    await settle(provider.getFixtureResult(ref));
    expect(calls.primary).toHaveLength(1);
  });

  it("volta a tentar depois da espera, então plano renovado entra sozinho", async () => {
    let renewed = false;
    stubFetch(() => (renewed ? json(EMPTY_OK) : json(PLAN_ERROR)));
    const provider = await loadProvider();
    await settle(provider.getFixturesBySeason("brasileirao_a"));
    renewed = true;
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    await settle(provider.getFixturesBySeason("la_liga"));
    expect(calls.primary).toHaveLength(2);
    expect(calls.reserve).toHaveLength(1);
  });

  it("a perna de odds usa a mesma conta: a recusa de uma vale pra outra", async () => {
    stubFetch(() => json({}, 401));
    const provider = await loadProvider();
    await settle(provider.getFixturesBySeason("brasileirao_a"));
    const { getOddsByBetId } = await import("@/lib/providers/odds/api-football/client");
    await expect(settle(getOddsByBetId(71, 2026, 10))).rejects.toMatchObject({
      name: "ApiFootballUnavailableError",
    });
    expect(calls.primary).toHaveLength(1);
  });

  it("limite por minuto é passageiro: a próxima chamada tenta de novo", async () => {
    stubFetch(() => json({ errors: { rateLimit: "Too many requests." } }));
    const provider = await loadProvider();
    await settle(provider.getFixturesBySeason("brasileirao_a"));
    await settle(provider.getFixturesBySeason("la_liga"));
    expect(calls.primary).toHaveLength(2);
  });
});
