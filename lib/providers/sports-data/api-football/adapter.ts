import { stadiumWithoutSponsor } from "@/lib/ai/language-guards";
import type { z } from "zod";

import { inMemoryCache } from "@/lib/cache/in-memory";
import { coalesceInFlight } from "@/lib/cache/in-flight";
import type { CacheStore } from "@/lib/cache/types";
import {
  createProviderClient,
  HttpClientError,
  HttpClientNetworkError,
  HttpClientTimeoutError,
  RetryableHttpError,
  type ProviderClient,
} from "@/lib/providers/http/client";
import {
  assertApiFootballAvailable,
  noteApiFootballFailure,
} from "@/lib/providers/sports-data/api-football/availability";
import {
  API_FOOTBALL_BASE_URL,
  isAwardedStatus,
  mapApiFootballStatus,
} from "@/lib/providers/sports-data/api-football/constants";
import {
  FIFTEEN_MINUTES,
  FIVE_MINUTES,
  ONE_DAY,
  ONE_HOUR,
  ONE_MINUTE,
  pickTtlForFixtureCollection,
} from "@/lib/providers/sports-data/cache-ttl";
import {
  ApiFootballApiError,
  ApiFootballError,
  ApiFootballHttpError,
  ApiFootballNetworkError,
  ApiFootballSchemaError,
  ApiFootballTimeoutError,
  ApiFootballUnavailableError,
} from "@/lib/providers/sports-data/api-football/errors";
import {
  envelopeErrorsAreEmpty,
  FixtureEnvelopeSchema,
  FixtureEventEnvelopeSchema,
  InjuryEnvelopeSchema,
  LineupEnvelopeSchema,
  StandingsEnvelopeSchema,
  StatusResponseSchema,
  TeamEnvelopeSchema,
  TopScorerEnvelopeSchema,
  type ApiFootballFixture,
  type ApiFootballFixtureEvent,
  type ApiFootballInjury,
  type ApiFootballLineup,
  type ApiFootballStandings,
  type ApiFootballStatus,
  type ApiFootballTeamItem,
  type ApiFootballTopScorer,
} from "@/lib/providers/sports-data/api-football/schemas";
import { API_FOOTBALL_TEAM_IDS } from "@/lib/providers/sports-data/api-football/team-ids";
import {
  API_FOOTBALL_LEAGUE_IDS,
  currentSeason as currentSeasonByLeague,
  seasonForDate,
  RUNTIME_TEAM_ID_LEAGUES,
  type SupportedLeague,
} from "@/lib/providers/sports-data/leagues";
import {
  canonicalizeOrPassthrough,
  canonicalizeTeamName,
} from "@/lib/providers/sports-data/team-names";
import {
  compositeFixtureKey,
  type FixtureRef,
  type NormalizedAssistEvent,
  type NormalizedFixture,
  type NormalizedFixtureEvents,
  type NormalizedFixtureResult,
  type NormalizedFixtureStatus,
  type NormalizedGoalEvent,
  type NormalizedH2H,
  type NormalizedInjury,
  type NormalizedLineup,
  type NormalizedLineupPlayer,
  type NormalizedStanding,
  type NormalizedStandingSplit,
  type NormalizedStandingTeam,
  type NormalizedTeamLineup,
  type NormalizedTopScorer,
  type ProviderCapabilities,
  type SportsDataProvider,
  type UpcomingTeamFixture,
  SportsDataNotFoundError,
  SportsDataTransientError,
  SportsDataUnsupportedError,
} from "@/lib/providers/sports-data/types";
import { safeCrestUrl } from "@/lib/providers/sports-data/crest-url";

// Cota da conta: plano Pro, 7.500 req/dia (confirmado pelo dono no #580; o free tier
// de 10 req/min e 100 req/dia não vale mais). O throttle de 8/min continua o do free
// tier, 20% abaixo do teto por minuto dele, por causa do auto-ban por rajada que
// suspendeu a conta no #7; subir esse número é decisão à parte (PLAN-580 §5.4). O
// limite por minuto do Pro ainda não foi lido do header `X-RateLimit-Limit`.
const API_FOOTBALL_QUOTA_HEADERS = {
  daily: "x-ratelimit-requests-remaining",
  dailyLimit: "x-ratelimit-requests-limit",
  perMinute: "X-RateLimit-Remaining",
} as const;

const apiFootballClient = createProviderClient({
  name: "api-football",
  concurrency: 2,
  throttle: { maxRequests: 8, windowMs: ONE_MINUTE },
  quotaHeaders: API_FOOTBALL_QUOTA_HEADERS,
});

// Cliente PRÓPRIO do estado ao vivo (#591, PLAN-580 §5.4): a busca do placar roda no
// render da página do jogo e não pode esperar na fila de 8/min do cliente
// compartilhado atrás de um predict (6-8 chamadas). Mesmos headers de cota, throttle
// 30/min (por instância), concorrência 2, teto de 4 s e sem retry: falhou, a página
// mostra a última leitura com a idade e a próxima visita tenta de novo.
export const API_FOOTBALL_LIVE_CLIENT_NAME = "api-football-live";
export const API_FOOTBALL_LIVE_TIMEOUT_MS = 4_000;

const apiFootballLiveClient = createProviderClient({
  name: API_FOOTBALL_LIVE_CLIENT_NAME,
  concurrency: 2,
  throttle: { maxRequests: 30, windowMs: ONE_MINUTE },
  quotaHeaders: API_FOOTBALL_QUOTA_HEADERS,
  timeoutMs: API_FOOTBALL_LIVE_TIMEOUT_MS,
  retry: { maxAttempts: 1 },
});

// Error classes live in ./errors — import them from there directly.

type Params = Record<string, string | number | undefined>;

function stripUndefined(params: Params): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function buildCacheKey(
  endpoint: string,
  params: Record<string, string | number>
): string {
  // Endpoint like "/fixtures/headtohead" -> "fixtures:headtohead"
  const endpointSegment = endpoint.replace(/^\//, "").replace(/\//g, ":");
  const entries = Object.entries(params).sort(([a], [b]) => a.localeCompare(b));
  const tail = entries.map(([k, v]) => `${k}:${v}`).join(":");
  return tail
    ? `sports-data:api-football:${endpointSegment}:${tail}`
    : `sports-data:api-football:${endpointSegment}`;
}

function buildUrl(
  endpoint: string,
  params: Record<string, string | number>
): string {
  const url = new URL(API_FOOTBALL_BASE_URL + endpoint);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, String(v));
  }
  return url.toString();
}

function requireApiKey(endpoint: string): string {
  const key = process.env.API_FOOTBALL_KEY;
  if (!key) {
    throw new ApiFootballUnavailableError(
      "API_FOOTBALL_KEY is not set. Define it in .env.local (see .env.example).",
      endpoint,
      {}
    );
  }
  return key;
}

type RequestOptions<S extends z.ZodTypeAny> = {
  endpoint: string;
  params: Params;
  schema: S;
  ttlMs: number;
  // When provided, overrides the default cache key (useful for collapsing
  // dynamic params like timezone into a single logical key).
  cacheKeyOverride?: string;
  cache?: CacheStore;
};

type FetchOptions<S extends z.ZodTypeAny> = {
  endpoint: string;
  params: Record<string, string | number>;
  schema: S;
  client: ProviderClient;
};

// Chamadas concorrentes pra mesma chave dividem UMA request (lib/cache/in-flight.ts).
function request<S extends z.ZodTypeAny>(
  opts: RequestOptions<S>
): Promise<z.infer<S>> {
  return coalesceInFlight(
    opts.cache ?? inMemoryCache,
    opts.cacheKeyOverride ?? buildCacheKey(opts.endpoint, stripUndefined(opts.params)),
    () => requestUncoalesced(opts),
  );
}

async function requestUncoalesced<S extends z.ZodTypeAny>(
  opts: RequestOptions<S>
): Promise<z.infer<S>> {
  const params = stripUndefined(opts.params);
  const cacheKey =
    opts.cacheKeyOverride ?? buildCacheKey(opts.endpoint, params);
  const cache = opts.cache ?? inMemoryCache;

  const cacheStart = Date.now();
  const cached = await cache.get<z.infer<S>>(cacheKey);
  if (cached !== undefined) {
    apiFootballClient.logCacheHit(opts.endpoint, Date.now() - cacheStart);
    return cached;
  }

  const { data } = await fetchAndParse({
    endpoint: opts.endpoint,
    params,
    schema: opts.schema,
    client: apiFootballClient,
  });
  await cache.set(cacheKey, data, opts.ttlMs);
  return data;
}

// Ida à API sem cache: HTTP + envelope de erros + Zod. `receivedAt` = instante em que a
// resposta HTTP chegou (o `fetched_at` do estado ao vivo, PLAN-580 §5.1/R12). Plano ou
// conta recusados há pouco nem saem (availability.ts).
async function fetchAndParse<S extends z.ZodTypeAny>(
  opts: FetchOptions<S>
): Promise<{ data: z.infer<S>; receivedAt: number }> {
  assertApiFootballAvailable(opts.endpoint, opts.params);
  try {
    return await fetchAndParseUnguarded(opts);
  } catch (err) {
    noteApiFootballFailure(err);
    throw err;
  }
}

async function fetchAndParseUnguarded<S extends z.ZodTypeAny>(
  opts: FetchOptions<S>
): Promise<{ data: z.infer<S>; receivedAt: number }> {
  const { params } = opts;
  const key = requireApiKey(opts.endpoint);
  const url = buildUrl(opts.endpoint, params);

  let result: { response: Response; text: string };
  let receivedAt: number;
  try {
    const r = await opts.client.send({
      endpoint: opts.endpoint,
      url,
      beforeSend: () => assertApiFootballAvailable(opts.endpoint, params),
      init: {
        method: "GET",
        headers: { "x-apisports-key": key, Accept: "application/json" },
      },
    });
    result = { response: r.response, text: r.text };
    receivedAt = Date.now();
  } catch (err) {
    if (err instanceof RetryableHttpError) {
      throw new ApiFootballHttpError(
        `Transient HTTP ${err.statusCode} on ${opts.endpoint}`,
        opts.endpoint,
        params,
        err.statusCode,
        err.body
      );
    }
    if (err instanceof HttpClientError) {
      throw new ApiFootballHttpError(
        `HTTP ${err.statusCode} on ${opts.endpoint}`,
        opts.endpoint,
        params,
        err.statusCode,
        err.body
      );
    }
    if (err instanceof HttpClientTimeoutError) {
      throw new ApiFootballTimeoutError(opts.endpoint, params);
    }
    if (err instanceof HttpClientNetworkError) {
      throw new ApiFootballNetworkError(opts.endpoint, params, err);
    }
    throw err;
  }

  const { response, text } = result;

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ApiFootballHttpError(
      `Invalid JSON from ${opts.endpoint}`,
      opts.endpoint,
      params,
      response.status,
      text.slice(0, 2048)
    );
  }

  const envelopeErrors = (json as { errors?: unknown }).errors;
  if (envelopeErrors !== undefined) {
    const errs = envelopeErrors as string[] | Record<string, string>;
    if (!envelopeErrorsAreEmpty(errs)) {
      throw new ApiFootballApiError(
        `API-Football returned errors for ${opts.endpoint}`,
        opts.endpoint,
        params,
        errs
      );
    }
  }

  const parsed = opts.schema.safeParse(json);
  if (!parsed.success) {
    console.error(
      JSON.stringify({
        provider: "api-football",
        endpoint: opts.endpoint,
        params,
        error: "schema_validation_failed",
        // Resposta de jogador (artilheiros, #617) traz nome, nascimento e
        // nacionalidade: fica fora do log (LGPD, minimização).
        ...(opts.endpoint.startsWith("/players")
          ? {}
          : { payload_preview: text.slice(0, 2048) }),
        zod_issues: parsed.error.issues.slice(0, 10),
      })
    );
    throw new ApiFootballSchemaError(
      `Schema validation failed for ${opts.endpoint}`,
      opts.endpoint,
      params,
      parsed.error
    );
  }

  return { data: parsed.data, receivedAt };
}

// ─── Season helper ───────────────────────────────────────────────────────────

// Reverse of API_FOOTBALL_LEAGUE_IDS. Used by the free getFixturesByDate when
// a caller passes leagueId but no explicit seasonOverride — we resolve the
// SupportedLeague so seasonForDate (season label logic lives in leagues.ts) can be
// applied to the requested date.
const SUPPORTED_LEAGUE_BY_API_FOOTBALL_ID: Record<number, SupportedLeague> =
  Object.fromEntries(
    Object.entries(API_FOOTBALL_LEAGUE_IDS).map(
      ([league, id]) => [id, league as SupportedLeague] as const
    )
  );

function seasonForApiFootballLeagueId(
  leagueId: number,
  date: string
): number {
  const league = SUPPORTED_LEAGUE_BY_API_FOOTBALL_ID[leagueId];
  if (!league) {
    throw new Error(
      `No SupportedLeague mapped for API-Football league id ${leagueId}. ` +
        `Pass seasonOverride explicitly or extend API_FOOTBALL_LEAGUE_IDS.`
    );
  }
  return seasonForDate(league, date);
}

// ─── Public typed API ────────────────────────────────────────────────────────

export async function getFixturesByDate(
  date: string,
  leagueId?: number,
  seasonOverride?: number
): Promise<ApiFootballFixture[]> {
  // API-Football requires `season` whenever `league` is supplied on /fixtures.
  const season =
    leagueId !== undefined
      ? (seasonOverride ?? seasonForApiFootballLeagueId(leagueId, date))
      : seasonOverride;
  const params = { date, league: leagueId, season, timezone: "UTC" };
  const cacheKey = buildCacheKey(
    "/fixtures",
    stripUndefined({ date, league: leagueId, season })
  );
  const envelope = await request({
    endpoint: "/fixtures",
    params,
    schema: FixtureEnvelopeSchema,
    ttlMs: ONE_HOUR,
    cacheKeyOverride: cacheKey,
  });
  return envelope.response;
}

// Builds the same /fixtures cache key that getFixturesByDate uses, so the
// adapter class method can tighten the TTL on the cached envelope after
// normalization.
function fixturesByDateCacheKey(
  date: string,
  leagueId: number,
  season: number
): string {
  return buildCacheKey("/fixtures", { date, league: leagueId, season });
}

export async function getFixturesByLeague(
  leagueId: number,
  season: number
): Promise<ApiFootballFixture[]> {
  const envelope = await request({
    endpoint: "/fixtures",
    params: { league: leagueId, season },
    schema: FixtureEnvelopeSchema,
    ttlMs: ONE_HOUR,
  });
  return envelope.response;
}

export async function getFixtureById(
  id: number
): Promise<ApiFootballFixture | undefined> {
  const envelope = await request({
    endpoint: "/fixtures",
    params: { id },
    schema: FixtureEnvelopeSchema,
    ttlMs: FIFTEEN_MINUTES,
  });
  return envelope.response[0];
}

// Estado ao vivo de um fixture (#591, PLAN-580 §5.1): o MESMO `/fixtures?id=` de
// getFixtureById, mas com chave de cache própria (não reaproveita os 15 min de lá), o
// cliente ao vivo (30/min, teto de 4 s) e cache em memória CURTO, só pra juntar rajadas
// na mesma instância: o cache que vale é a row de `match_live_states`, e com 60 s nos
// dois uma instância gravaria como "buscado agora" um payload de quase 1 min (R12).
// `fetchedAt` = instante da resposta HTTP, também quando sai deste cache.
export const LIVE_FIXTURE_CACHE_TTL_MS = 15_000;

export type ApiFootballLiveFetch = {
  fixture: ApiFootballFixture | undefined;
  fetchedAt: Date;
};

function liveFixtureCacheKey(id: number): string {
  return `sports-data:${API_FOOTBALL_LIVE_CLIENT_NAME}:fixtures:id:${id}`;
}

export function getFixtureLive(
  id: number,
  cache: CacheStore = inMemoryCache
): Promise<ApiFootballLiveFetch> {
  const cacheKey = liveFixtureCacheKey(id);
  return coalesceInFlight(cache, cacheKey, async () => {
    const cacheStart = Date.now();
    const cached = await cache.get<ApiFootballLiveFetch>(cacheKey);
    if (cached !== undefined) {
      apiFootballLiveClient.logCacheHit("/fixtures", Date.now() - cacheStart);
      return cached;
    }
    const { data, receivedAt } = await fetchAndParse({
      endpoint: "/fixtures",
      params: { id },
      schema: FixtureEnvelopeSchema,
      client: apiFootballLiveClient,
    });
    const out: ApiFootballLiveFetch = {
      fixture: data.response[0],
      fetchedAt: new Date(receivedAt),
    };
    await cache.set(cacheKey, out, LIVE_FIXTURE_CACHE_TTL_MS);
    return out;
  });
}

// Resposta CRUA de `/fixtures?id=` (1 id) ou `/fixtures?ids=` (até 20) pro probe do #600
// (scripts/probe-live-fixture.ts): corpo sem Zod e headers de cota, pra conferir o
// payload real e virar fixture de replay. Sem cache e fora do caminho de produção. Usa o
// cliente compartilhado (teto de 10 s): `ids=` com 20 jogos traz eventos, escalações e
// estatísticas e passa fácil dos 4 s do cliente ao vivo. Corpo que não é JSON volta como
// `bodyText` em vez de lançar, pra o operador ver o que a API mandou.
export type ApiFootballRawFetch = {
  statusCode: number;
  quotaHeaders: Record<string, string>;
  body: unknown;
  bodyText: string | null;
  receivedAt: Date;
};

export const RAW_FIXTURES_MAX_IDS = 20;

export async function getFixturesRaw(
  ids: number[]
): Promise<ApiFootballRawFetch> {
  if (ids.length === 0 || ids.length > RAW_FIXTURES_MAX_IDS) {
    throw new Error(`getFixturesRaw: 1 a ${RAW_FIXTURES_MAX_IDS} ids`);
  }
  const params: Record<string, string | number> =
    ids.length === 1 ? { id: ids[0]! } : { ids: ids.join("-") };
  const r = await apiFootballClient.send({
    endpoint: "/fixtures",
    url: buildUrl("/fixtures", params),
    init: {
      method: "GET",
      headers: {
        "x-apisports-key": requireApiKey("/fixtures"),
        Accept: "application/json",
      },
    },
  });
  const quotaHeaders: Record<string, string> = {};
  r.response.headers.forEach((value, name) => {
    if (name.toLowerCase().startsWith("x-ratelimit")) {
      quotaHeaders[name] = value;
    }
  });
  let body: unknown = null;
  let bodyText: string | null = null;
  try {
    body = JSON.parse(r.text) as unknown;
  } catch {
    bodyText = r.text.slice(0, 2048);
  }
  return {
    statusCode: r.statusCode,
    quotaHeaders,
    body,
    bodyText,
    receivedAt: new Date(),
  };
}

// Eventos de um fixture (/fixtures/events?fixture={id}, #290) pros mercados de
// jogador. Cache 15min (settlement roda no cron, não em loop). Cada item é um
// gol/cartão/substituição/VAR — o normalizer filtra gols/assists de 90'.
export async function getFixtureEvents(
  fixtureId: number
): Promise<ApiFootballFixtureEvent[]> {
  const envelope = await request({
    endpoint: "/fixtures/events",
    params: { fixture: fixtureId },
    schema: FixtureEventEnvelopeSchema,
    ttlMs: FIFTEEN_MINUTES,
  });
  return envelope.response;
}

export async function getH2H(
  team1: number,
  team2: number,
  last?: number
): Promise<ApiFootballFixture[]> {
  const [a, b] = team1 < team2 ? [team1, team2] : [team2, team1];
  const params = { h2h: `${a}-${b}`, last };
  const envelope = await request({
    endpoint: "/fixtures/headtohead",
    params,
    schema: FixtureEnvelopeSchema,
    ttlMs: ONE_DAY,
  });
  return envelope.response;
}

export async function getStandings(
  leagueId: number,
  season: number
): Promise<ApiFootballStandings | undefined> {
  const envelope = await request({
    endpoint: "/standings",
    params: { league: leagueId, season },
    schema: StandingsEnvelopeSchema,
    ttlMs: ONE_HOUR,
  });
  return envelope.response[0];
}

export async function getInjuries(args: {
  fixtureId?: number;
  teamId?: number;
}): Promise<ApiFootballInjury[]> {
  if (args.fixtureId === undefined && args.teamId === undefined) {
    throw new Error("getInjuries requires fixtureId or teamId");
  }
  const params: Params = {
    fixture: args.fixtureId,
    team: args.teamId,
  };
  const envelope = await request({
    endpoint: "/injuries",
    params,
    schema: InjuryEnvelopeSchema,
    ttlMs: FIVE_MINUTES,
  });
  return envelope.response;
}

export async function getLineups(
  fixtureId: number
): Promise<ApiFootballLineup[]> {
  const cacheKey = buildCacheKey("/fixtures/lineups", { fixture: fixtureId });
  const envelope = await request({
    endpoint: "/fixtures/lineups",
    params: { fixture: fixtureId },
    schema: LineupEnvelopeSchema,
    ttlMs: FIVE_MINUTES,
    cacheKeyOverride: cacheKey,
  });
  return envelope.response;
}

// 1 request por liga/temporada por dia (por instância). Usado só na resolução de
// team id em runtime das copas (RUNTIME_TEAM_ID_LEAGUES).
export async function getTeamsByLeague(
  leagueId: number,
  season: number
): Promise<ApiFootballTeamItem[]> {
  const envelope = await request({
    endpoint: "/teams",
    params: { league: leagueId, season },
    schema: TeamEnvelopeSchema,
    ttlMs: ONE_DAY,
  });
  return envelope.response;
}

export async function getTeamForm(
  teamId: number,
  last: number
): Promise<ApiFootballFixture[]> {
  if (last < 1 || last > 99) {
    throw new Error("getTeamForm `last` must be between 1 and 99");
  }
  const envelope = await request({
    endpoint: "/fixtures",
    params: { team: teamId, last },
    schema: FixtureEnvelopeSchema,
    ttlMs: ONE_HOUR,
  });
  return envelope.response;
}

// Próximos jogos do time em TODAS as competições (#617). `next` conta a partir de
// agora, então inclui o próprio jogo analisado; quem chama filtra.
export async function getTeamUpcoming(
  teamId: number,
  next: number
): Promise<ApiFootballFixture[]> {
  if (next < 1 || next > 99) {
    throw new Error("getTeamUpcoming `next` must be between 1 and 99");
  }
  const envelope = await request({
    endpoint: "/fixtures",
    params: { team: teamId, next },
    schema: FixtureEnvelopeSchema,
    ttlMs: ONE_HOUR,
  });
  return envelope.response;
}

// Artilheiros da competição (#617): até 20 linhas, 1 request por liga/temporada/dia
// (por instância).
export async function getTopScorers(
  leagueId: number,
  season: number
): Promise<ApiFootballTopScorer[]> {
  const envelope = await request({
    endpoint: "/players/topscorers",
    params: { league: leagueId, season },
    schema: TopScorerEnvelopeSchema,
    ttlMs: ONE_DAY,
  });
  return envelope.response;
}

// Calls /status — does NOT count against the daily quota. Useful for diagnostics
// and to verify how many real API calls a script consumed.
export async function getApiStatus(): Promise<ApiFootballStatus["response"]> {
  const envelope = await request({
    endpoint: "/status",
    params: {},
    schema: StatusResponseSchema,
    // Don't cache — purpose is to read live counters.
    ttlMs: 1,
  });
  return envelope.response;
}

// ─── SportsDataProvider adapter ──────────────────────────────────────────────
// Wraps the free functions above and normalizes API-Football's native shapes
// into provider-agnostic types. Internal errors (ApiFootball*Error) are
// mapped to the SportsData{Transient,NotFound,Unsupported}Error contract
// that FallbackProvider relies on for the cascade decision.

const PROVIDER_NAME = "api-football" as const;

function mapStatusToNormalized(short: string): NormalizedFixtureStatus {
  const v = mapApiFootballStatus(short);
  if (v === "scheduled") return "scheduled";
  if (v === "live") return "live";
  if (v === "finished") return "finished";
  if (v === "postponed") return "postponed";
  if (v === "cancelled") return "cancelled";
  return "other";
}

function toNormalizedFixture(
  f: ApiFootballFixture,
  league: SupportedLeague
): NormalizedFixture {
  const home = canonicalizeOrPassthrough(f.teams.home.name, league);
  const away = canonicalizeOrPassthrough(f.teams.away.name, league);
  const kickoffAt = new Date(f.fixture.timestamp * 1000).toISOString();
  // Escudo (#578): só a chave quando há valor, pra não mexer em toStrictEqual de H2H/forma.
  const homeCrestUrl = safeCrestUrl(f.teams.home.logo);
  const awayCrestUrl = safeCrestUrl(f.teams.away.logo);
  return {
    id: compositeFixtureKey({
      league,
      kickoffAt,
      homeTeam: home,
      awayTeam: away,
    }),
    league,
    kickoffAt,
    kickoffTimestampMs: f.fixture.timestamp * 1000,
    homeTeam: home,
    awayTeam: away,
    status: mapStatusToNormalized(f.fixture.status.short),
    score: { home: f.goals.home, away: f.goals.away },
    ...(isAwardedStatus(f.fixture.status.short) ? { awarded: true } : {}),
    venue: stadiumWithoutSponsor(f.fixture.venue?.name),
    round: f.league.round || undefined,
    ...(homeCrestUrl ? { homeCrestUrl } : {}),
    ...(awayCrestUrl ? { awayCrestUrl } : {}),
  };
}

// "Friendlies Clubs" na API-Football (#618). O nome cobre id novo/variante
// ("Club Friendlies", "Friendlies Clubs"). Amistoso de seleção (id 10, "Friendlies")
// NÃO entra: antes de Copa é quase toda a forma da seleção.
const API_FOOTBALL_CLUB_FRIENDLIES_ID = 667;
const isClubFriendlyName = (name: string) =>
  /friendl/i.test(name) && /club/i.test(name);

// Competição de origem (#618): o fixture da forma vem de qualquer competição do time.
function toFixtureCompetition(
  f: ApiFootballFixture
): NonNullable<NormalizedFixture["competition"]> {
  const league = SUPPORTED_LEAGUE_BY_API_FOOTBALL_ID[f.league.id];
  const name = f.league.name.trim() || `league ${f.league.id}`;
  return {
    name,
    ...(league ? { league } : {}),
    friendly:
      f.league.id === API_FOOTBALL_CLUB_FRIENDLIES_ID ||
      isClubFriendlyName(name),
  };
}

// Settlement result: 90' regulation score from `score.fulltime` — NOT `goals`,
// which on knockout fixtures already includes extra time. `fulltime` is null
// until the 90' result exists, so regulationScore is null for not-yet-played
// matches.
function toNormalizedFixtureResult(
  f: ApiFootballFixture
): NormalizedFixtureResult {
  const ft = f.score.fulltime;
  const regulationScore =
    ft.home !== null && ft.away !== null
      ? { home: ft.home, away: ft.away }
      : null;
  // #354: split do 1º tempo (já parseado em schemas.ts). null quando indisponível
  // → first_half_score fica PENDING (prefer-skip).
  const ht = f.score.halftime;
  const halftimeScore =
    ht.home !== null && ht.away !== null
      ? { home: ht.home, away: ht.away }
      : null;
  const short = f.fixture.status.short;
  return {
    status: mapStatusToNormalized(short),
    regulationScore,
    halftimeScore,
    ...(isAwardedStatus(short) ? { awarded: true } : {}),
  };
}

// Settlement de scorer/assist (#290): normaliza /fixtures/events pro shape
// neutro. base REGULATION-90 (espelha toNormalizedFixtureResult, que usa
// score.fulltime, NÃO goals que já inclui prorrogação): `time.elapsed <= 90`
// (+ acréscimos de 1º/2º tempo, elapsed segue <= 90+extra mas a api-football
// reporta o 2º tempo de acréscimos como elapsed=90 com `extra`) crédita;
// prorrogação (91-120) e pênaltis de disputa NÃO. Gol normal/pênalti creditam o
// autor; OWN GOAL marca isOwnGoal=true e NÃO credita (regra de mercado: artilheiro
// é quem marca a favor). `eventsAvailable` só true num fixture finalizado com fetch
// OK. Wire `player.id`/`assist.id` NÃO verificado ao vivo → nullable, match por
// nome no fallback. Defensivo: evento sem nome de jogador é dropado (não dá pra
// settlar uma seleção sem identidade).
function isRegulationMinute(elapsed: number | null): boolean {
  // null elapsed (raríssimo) é conservadoramente tratado como regulation=false
  // (não credita um gol sem minuto confiável). Prorrogação > 90.
  if (elapsed === null) return false;
  return elapsed <= 90;
}

function toNormalizedFixtureEvents(
  f: ApiFootballFixture,
  rawEvents: ApiFootballFixtureEvent[]
): NormalizedFixtureEvents {
  const status = mapStatusToNormalized(f.fixture.status.short);
  const homeTeamId = f.teams.home.id;
  const goals: NormalizedGoalEvent[] = [];
  const assists: NormalizedAssistEvent[] = [];

  for (const ev of rawEvents) {
    if (ev.type !== "Goal") continue;
    const detail = ev.detail ?? "";
    // "Missed Penalty" NÃO é gol — dropa (api-football usa type=Goal pra ele).
    if (detail === "Missed Penalty") continue;
    const playerName = ev.player?.name || null;
    const isOwnGoal = detail === "Own Goal";
    const isPenalty = detail === "Penalty";
    // Cobrança de disputa vem com elapsed 91+ (visto ao vivo, #600), mas a marca
    // explícita não depende disso (jogo sem prorrogação vai direto aos pênaltis).
    const isRegulation =
      isRegulationMinute(ev.time.elapsed) &&
      !/penalty shootout/i.test(ev.comments ?? "");
    // Time ausente ou desconhecido fica null: chutar um lado erraria "quem marca primeiro".
    const teamId = ev.team?.id ?? null;
    const teamSide =
      teamId === null
        ? null
        : teamId === homeTeamId
          ? "home"
          : teamId === f.teams.away.id
            ? "away"
            : null;
    goals.push({
      playerId: ev.player?.id ?? null,
      playerName,
      teamSide,
      minute: ev.time.elapsed,
      isPenalty,
      isOwnGoal,
      isRegulation,
    });
    // Assistência: só num gol não-own-goal com `assist` presente (own goal não
    // tem assistente creditável).
    const assistName = ev.assist?.name ?? null;
    if (!isOwnGoal && assistName) {
      assists.push({
        playerId: ev.assist?.id ?? null,
        playerName: assistName,
        teamSide,
        minute: ev.time.elapsed,
        isRegulation,
      });
    }
  }

  return {
    fixtureStatus: status,
    // eventsAvailable só num fixture FINALIZADO (mid-game os eventos não são
    // autoritativos). Espelha "settla só no 90' finalizado" do getFixtureResult.
    eventsAvailable: status === "finished",
    goals,
    assists,
  };
}

type ApiFootballStandingSplit =
  ApiFootballStandings["league"]["standings"][number][number]["home"];

// Home/away splits can be null (whole object) or have null fields — e.g. the
// World Cup (neutral venues / pre-tournament). homeSplit/awaySplit are optional
// in the normalized shape, so omit them rather than emit nulls.
function toNormalizedSplit(
  split: ApiFootballStandingSplit
): NormalizedStandingSplit | undefined {
  if (!split) return undefined;
  const { played, win, draw, lose, goals } = split;
  if (
    played == null ||
    win == null ||
    draw == null ||
    lose == null ||
    goals.for == null ||
    goals.against == null
  ) {
    return undefined;
  }
  return {
    played,
    wins: win,
    draws: draw,
    losses: lose,
    goalsFor: goals.for,
    goalsAgainst: goals.against,
  };
}

function toNormalizedStanding(
  s: ApiFootballStandings,
  league: SupportedLeague
): NormalizedStanding {
  const tables = s.league.standings.map((group) => {
    const teams: NormalizedStandingTeam[] = group.map((row) => {
      const teamName = canonicalizeOrPassthrough(row.team.name, league);
      const homeSplit = toNormalizedSplit(row.home);
      const awaySplit = toNormalizedSplit(row.away);
      return {
        position: row.rank,
        team: teamName,
        played: row.all.played,
        won: row.all.win,
        draw: row.all.draw,
        lost: row.all.lose,
        goalsFor: row.all.goals.for,
        goalsAgainst: row.all.goals.against,
        points: row.points,
        ...(homeSplit ? { homeSplit } : {}),
        ...(awaySplit ? { awaySplit } : {}),
      } satisfies NormalizedStandingTeam;
    });
    const first = group[0];
    const groupLabel =
      first?.group && first.group.trim() !== "" ? first.group : undefined;
    return groupLabel ? { group: groupLabel, teams } : { teams };
  });
  return { league, season: s.league.season, tables };
}

function mapApiFootballPositionToLabel(
  pos: string | null | undefined
): string | undefined {
  switch (pos) {
    case "G":
      return "GK";
    case "D":
      return "DEF";
    case "M":
      return "MID";
    case "F":
      return "FWD";
    default:
      return undefined;
  }
}

function mapApiFootballAbsenceStatus(
  injury: ApiFootballInjury
): NormalizedInjury["status"] {
  const type = (injury.player.type ?? "").toLowerCase();
  const reason = (injury.player.reason ?? "").toLowerCase();
  if (type.includes("questionable") || reason.includes("doubt"))
    return "doubtful";
  if (reason.includes("card") || reason.includes("suspension"))
    return "suspended";
  return "injured";
}

// Times canônicos pela liga ANALISADA: num jogo desta liga batem com o match do banco
// (é assim que o caller reconhece o próprio jogo); nos de outra competição passam crus.
function toUpcomingTeamFixture(
  f: ApiFootballFixture,
  league: SupportedLeague
): UpcomingTeamFixture {
  return {
    kickoffAt: new Date(f.fixture.timestamp * 1000).toISOString(),
    kickoffTimestampMs: f.fixture.timestamp * 1000,
    homeTeam: canonicalizeOrPassthrough(f.teams.home.name, league),
    awayTeam: canonicalizeOrPassthrough(f.teams.away.name, league),
    competition: f.league.name,
    ...(f.league.round ? { round: f.league.round } : {}),
  };
}

// A 1ª linha de `statistics` é a da competição pedida. Sem gols contados → fora.
function toNormalizedTopScorer(
  row: ApiFootballTopScorer,
  league: SupportedLeague
): NormalizedTopScorer[] {
  const stat = row.statistics[0];
  const goals = stat?.goals?.total;
  if (!stat || goals === null || goals === undefined) return [];
  return [
    {
      player: { name: row.player.name },
      team: canonicalizeOrPassthrough(stat.team.name, league),
      goals,
    },
  ];
}

function toNormalizedInjury(injury: ApiFootballInjury): NormalizedInjury {
  const status = mapApiFootballAbsenceStatus(injury);
  return {
    player: {
      name: injury.player.name,
      // #619: id pro cruzamento com a escalação (o nome aqui é o curto).
      providerPlayerId: `api-football:${injury.player.id}`,
    },
    type: status === "suspended" ? "suspension" : "injury",
    reason: injury.player.reason ?? undefined,
    status,
    // Proveniência (ADR 0026, #226): API-Football é dado estruturado licenciado →
    // oficial. confidence/capturedAt ficam pro fallback não-oficial (#227).
    source: "official",
  };
}

function toNormalizedLineupPlayer(
  entry: ApiFootballLineup["startXI"][number]
): NormalizedLineupPlayer {
  return {
    name: entry.player.name,
    shirtNumber: entry.player.number ?? undefined,
    position: mapApiFootballPositionToLabel(entry.player.pos),
    // #619: id estável pro diff entre escalações (o nome varia de grafia).
    ...(entry.player.id !== null
      ? { providerPlayerId: `api-football:${entry.player.id}` }
      : {}),
  };
}

function toNormalizedTeamLineup(
  lineup: ApiFootballLineup,
  league: SupportedLeague
): NormalizedTeamLineup {
  const starters = lineup.startXI.map(toNormalizedLineupPlayer);
  const bench = lineup.substitutes.map(toNormalizedLineupPlayer);
  return {
    team: canonicalizeOrPassthrough(lineup.team.name, league),
    formation: lineup.formation ?? undefined,
    starters,
    bench,
  };
}

function wrapApiFootballError(
  err: unknown,
  method: string,
  context: Record<string, unknown>
): never {
  // Schema mismatches indicate provider response drift — retry on fallback
  // is the safer bet than failing the whole prediction (which would happen
  // if we re-threw as NotFound).
  if (err instanceof ApiFootballSchemaError) {
    throw new SportsDataTransientError(
      `Schema mismatch on ${err.endpoint}`,
      PROVIDER_NAME,
      method,
      err,
      context
    );
  }
  if (err instanceof ApiFootballTimeoutError) {
    throw new SportsDataTransientError(
      `Timed out on ${err.endpoint}`,
      PROVIDER_NAME,
      method,
      err,
      context
    );
  }
  if (err instanceof ApiFootballHttpError) {
    // 5xx and 429 reach here only after exhausting retries; transient. 401/403 say the
    // key or account was refused, not that the input was wrong: the fallback can answer.
    if (
      err.status >= 500 ||
      err.status === 429 ||
      err.status === 401 ||
      err.status === 403
    ) {
      throw new SportsDataTransientError(
        `HTTP ${err.status} on ${err.endpoint}`,
        PROVIDER_NAME,
        method,
        err,
        context
      );
    }
    // Other 4xx — endpoint-specific not-found / bad-request. Not
    // transient, do NOT cascade.
    throw new SportsDataNotFoundError(
      `HTTP ${err.status} on ${err.endpoint}: ${err.body.slice(0, 200)}`,
      PROVIDER_NAME,
      method,
      context
    );
  }
  if (err instanceof ApiFootballApiError) {
    // API-Football envelope errors. The most common are auth/quota issues
    // (account suspended, daily limit hit) which surface here. Treat as
    // transient so FallbackProvider takes over — but bubble up the specific
    // error message so logs make the cause obvious.
    throw new SportsDataTransientError(
      `Envelope error on ${err.endpoint}: ${JSON.stringify(err.errors)}`,
      PROVIDER_NAME,
      method,
      err,
      context
    );
  }
  if (err instanceof ApiFootballError) {
    throw new SportsDataTransientError(
      err.message,
      PROVIDER_NAME,
      method,
      err,
      context
    );
  }
  // Programmer error (TypeError, etc.) — surface unchanged.
  throw err;
}

// Dedupe de /teams em voo: predict.ts dispara getTeamForm ×2 + getH2H em
// paralelo, e numa instância fria cada um erraria o cache e faria sua própria
// request. A promise compartilhada sai do mapa ao assentar (o cache de 1 dia
// cobre as chamadas seguintes).
const teamsInFlight = new Map<string, Promise<ApiFootballTeamItem[]>>();

function getTeamsByLeagueShared(
  leagueId: number,
  season: number
): Promise<ApiFootballTeamItem[]> {
  const key = `${leagueId}:${season}`;
  let pending = teamsInFlight.get(key);
  if (!pending) {
    pending = getTeamsByLeague(leagueId, season).finally(() => {
      teamsInFlight.delete(key);
    });
    teamsInFlight.set(key, pending);
  }
  return pending;
}

async function resolveApiFootballTeamId(
  canonicalName: string,
  league: SupportedLeague,
  method: string
): Promise<number> {
  const id = API_FOOTBALL_TEAM_IDS[league][canonicalName];
  if (id !== undefined) return id;

  const context = { canonicalName, league };
  if (!RUNTIME_TEAM_ID_LEAGUES.has(league)) {
    // Map is empty (account-suspension stub) or the canonical name isn't
    // covered. Treat as transient so FallbackProvider tries the next
    // adapter; an unmapped canonical team is functionally equivalent to an
    // outage from the caller's perspective.
    throw new SportsDataTransientError(
      `No API-Football team ID mapped for "${canonicalName}" in ${league}. ` +
        `Populate via scripts/generate-team-ids.ts --provider=api-football.`,
      PROVIDER_NAME,
      method,
      undefined,
      context
    );
  }

  // Copas (ADR 0045, emenda 2026-09-27): sem mapa estático, casa o nome contra
  // /teams da temporada passando cada nome pelo mesmo canonicalize do sync de
  // fixtures — assim alias e passthrough resolvem igual ao nome gravado no match.
  // Qualquer falha do /teams vira Transient, como o time não mapeado acima (um
  // 4xx não pode virar NotFound e mascarar o cascade).
  let teams: ApiFootballTeamItem[];
  try {
    teams = await getTeamsByLeagueShared(
      API_FOOTBALL_LEAGUE_IDS[league],
      currentSeasonByLeague(league)
    );
  } catch (err) {
    throw new SportsDataTransientError(
      `API-Football /teams failed while resolving "${canonicalName}" in ${league}.`,
      PROVIDER_NAME,
      method,
      err,
      context
    );
  }
  const hits = teams.filter(
    (t) => canonicalizeOrPassthrough(t.team.name, league) === canonicalName
  );
  const [hit] = hits;
  if (hit && hits.length === 1) return hit.team.id;
  throw new SportsDataTransientError(
    `API-Football /teams returned ${hits.length} matches for "${canonicalName}" in ${league}.`,
    PROVIDER_NAME,
    method,
    undefined,
    context
  );
}

// API-Football reports injuries=false in /leagues coverage for EVERY World Cup
// season on record (2010, 2014, 2018, 2022, 2026) and /injuries returns no rows
// for league 1. It is a structural gap for the competition, not a pre-tournament
// state (club leagues on the same plan report injuries=true). football-data.org
// (the fallback) has no injuries either. So injuries are genuinely unavailable
// for the World Cup — surface that as Unsupported so predict.ts sets
// absences_available=false ("dados indisponíveis") instead of the empty-list
// path that reads as "squad fully fit". See ADR-0006.
const WORLD_CUP_NO_INJURIES =
  "API-Football has no injury coverage for the World Cup competition";

// Jogo não encontrado no fornecedor não é "ninguém machucado": sai como busca que falhou,
// e quem chama trata os desfalques como indisponíveis.
function injuriesFixtureNotMatched(ref: FixtureRef): SportsDataTransientError {
  return new SportsDataTransientError(
    "Fixture not matched for injuries",
    PROVIDER_NAME,
    "getInjuriesByFixture",
    null,
    { ref },
  );
}

export class ApiFootballAdapter implements SportsDataProvider {
  readonly capabilities: ProviderCapabilities = {
    name: PROVIDER_NAME,
    supportsInjuries: true,
    supportsLineups: true,
    supportsFixtureEvents: true,
    // Desfalques (#227): mesma cobertura das injuries (BR/CL; WC lança Unsupported).
    supportsAbsences: true,
    supportedLeagues: new Set<SupportedLeague>([
      "brasileirao_a",
      "champions_league",
      "world_cup",
      "serie_a",
      "bundesliga",
      "ligue_1",
      "copa_libertadores",
      "copa_sudamericana",
      "premier_league",
      "la_liga",
    ]),
  };

  async getFixturesByDate(
    date: string,
    league: SupportedLeague
  ): Promise<NormalizedFixture[]> {
    try {
      const leagueId = API_FOOTBALL_LEAGUE_IDS[league];
      const season = seasonForDate(league, date);
      const fixtures = await getFixturesByDate(date, leagueId, season);
      const normalized = fixtures.map((f) => toNormalizedFixture(f, league));
      // Tighten cache TTL after normalization, mirroring the football-data-org
      // adapter: TTL heuristics operate on NormalizedFixture so both providers
      // share the same imminent/live/finished rules from cache-ttl.ts.
      const tighterTtl = pickTtlForFixtureCollection(normalized);
      if (tighterTtl < ONE_HOUR) {
        const cacheKey = fixturesByDateCacheKey(date, leagueId, season);
        const cached = await inMemoryCache.get(cacheKey);
        if (cached !== undefined) {
          await inMemoryCache.set(cacheKey, cached, tighterTtl);
        }
      }
      return normalized;
    } catch (err) {
      wrapApiFootballError(err, "getFixturesByDate", { date, league });
    }
  }

  async getFixturesBySeason(
    league: SupportedLeague,
    season?: number
  ): Promise<NormalizedFixture[]> {
    try {
      const leagueId = API_FOOTBALL_LEAGUE_IDS[league];
      const seasonValue = season ?? currentSeasonByLeague(league);
      // One call covers the whole competition+season: /fixtures?league&season
      // (the free getFixturesByLeague), then normalize through the SAME path
      // getFixturesByDate uses so both entry points emit identical fixtures.
      const fixtures = await getFixturesByLeague(leagueId, seasonValue);
      return fixtures.map((f) => toNormalizedFixture(f, league));
    } catch (err) {
      wrapApiFootballError(err, "getFixturesBySeason", { league, season });
    }
  }

  async getFixtureByMatch(
    ref: FixtureRef
  ): Promise<NormalizedFixture | undefined> {
    try {
      const date = ref.kickoffAt.slice(0, 10);
      const candidates = await this.getFixturesByDate(date, ref.league);
      return candidates.find(
        (f) =>
          f.homeTeam === ref.homeTeam &&
          f.awayTeam === ref.awayTeam &&
          // Same calendar day already filtered above; allow same-day kickoffs
          // even if the exact hour drifts between providers.
          f.kickoffAt.slice(0, 10) === date
      );
    } catch (err) {
      // getFixturesByDate already wraps; this layer just adds ref context.
      if (err instanceof SportsDataTransientError) {
        throw new SportsDataTransientError(
          err.message,
          PROVIDER_NAME,
          "getFixtureByMatch",
          err.originalError,
          { ref }
        );
      }
      throw err;
    }
  }

  async getFixtureResult(
    ref: FixtureRef
  ): Promise<NormalizedFixtureResult | undefined> {
    try {
      // Pull the raw fixture (carries score.fulltime, dropped by normalization)
      // by (date, league), matching on canonical team names — same pattern as
      // getLineups/getInjuriesByFixture.
      const leagueId = API_FOOTBALL_LEAGUE_IDS[ref.league];
      const season = seasonForDate(ref.league, ref.kickoffAt.slice(0, 10));
      const native = await getFixturesByDate(
        ref.kickoffAt.slice(0, 10),
        leagueId,
        season
      );
      const match = native.find(
        (f) =>
          canonicalizeOrPassthrough(f.teams.home.name, ref.league) ===
            ref.homeTeam &&
          canonicalizeOrPassthrough(f.teams.away.name, ref.league) ===
            ref.awayTeam
      );
      if (!match) return undefined;
      return toNormalizedFixtureResult(match);
    } catch (err) {
      if (err instanceof SportsDataTransientError) throw err;
      wrapApiFootballError(err, "getFixtureResult", { ref });
    }
  }

  async getFixtureEvents(
    ref: FixtureRef
  ): Promise<NormalizedFixtureEvents | undefined> {
    try {
      // Resolve o fixture EXATAMENTE como getFixtureResult (date+nome canônico),
      // depois busca eventos por fixture.id. Eventos só são autoritativos num
      // fixture finalizado — toNormalizedFixtureEvents reflete isso em
      // eventsAvailable.
      const leagueId = API_FOOTBALL_LEAGUE_IDS[ref.league];
      const season = seasonForDate(ref.league, ref.kickoffAt.slice(0, 10));
      const native = await getFixturesByDate(
        ref.kickoffAt.slice(0, 10),
        leagueId,
        season
      );
      const match = native.find(
        (f) =>
          canonicalizeOrPassthrough(f.teams.home.name, ref.league) ===
            ref.homeTeam &&
          canonicalizeOrPassthrough(f.teams.away.name, ref.league) ===
            ref.awayTeam
      );
      if (!match) return undefined;
      const rawEvents = await getFixtureEvents(match.fixture.id);
      return toNormalizedFixtureEvents(match, rawEvents);
    } catch (err) {
      if (err instanceof SportsDataTransientError) throw err;
      wrapApiFootballError(err, "getFixtureEvents", { ref });
    }
  }

  async getH2H(
    homeTeam: string,
    awayTeam: string,
    league: SupportedLeague,
    last = 5
  ): Promise<NormalizedH2H[]> {
    try {
      const homeId = await resolveApiFootballTeamId(homeTeam, league, "getH2H");
      const awayId = await resolveApiFootballTeamId(awayTeam, league, "getH2H");
      const fixtures = await getH2H(homeId, awayId, last);
      return fixtures.map((f) => toNormalizedFixture(f, league));
    } catch (err) {
      if (
        err instanceof SportsDataTransientError ||
        err instanceof SportsDataNotFoundError
      ) {
        throw err;
      }
      wrapApiFootballError(err, "getH2H", { homeTeam, awayTeam, league, last });
    }
  }

  async getStandings(
    league: SupportedLeague,
    season?: number
  ): Promise<NormalizedStanding | undefined> {
    try {
      const leagueId = API_FOOTBALL_LEAGUE_IDS[league];
      const seasonValue = season ?? currentSeasonByLeague(league);
      const native = await getStandings(leagueId, seasonValue);
      if (!native) return undefined;
      return toNormalizedStanding(native, league);
    } catch (err) {
      wrapApiFootballError(err, "getStandings", { league, season });
    }
  }

  async getInjuriesByFixture(
    ref: FixtureRef
  ): Promise<{ home: NormalizedInjury[]; away: NormalizedInjury[] }> {
    if (ref.league === "world_cup") {
      throw new SportsDataUnsupportedError(
        WORLD_CUP_NO_INJURIES,
        PROVIDER_NAME,
        "getInjuriesByFixture"
      );
    }
    try {
      const fixture = await this.getFixtureByMatch(ref);
      if (!fixture) {
        console.warn(
          JSON.stringify({
            event: "injuries_fixture_not_matched",
            league: ref.league,
            kickoffAt: ref.kickoffAt,
            homeTeam: ref.homeTeam,
            awayTeam: ref.awayTeam,
          })
        );
        throw injuriesFixtureNotMatched(ref);
      }
      // We need the API-Football fixture ID, but getFixtureByMatch went
      // through normalization which discarded it. Fetch the raw fixture by
      // (date, league) and pull the native id by team name match.
      const leagueId = API_FOOTBALL_LEAGUE_IDS[ref.league];
      const season = seasonForDate(ref.league, ref.kickoffAt.slice(0, 10));
      const native = await getFixturesByDate(
        ref.kickoffAt.slice(0, 10),
        leagueId,
        season
      );
      const match = native.find(
        (f) =>
          canonicalizeOrPassthrough(f.teams.home.name, ref.league) ===
            ref.homeTeam &&
          canonicalizeOrPassthrough(f.teams.away.name, ref.league) ===
            ref.awayTeam
      );
      if (!match) {
        console.warn(
          JSON.stringify({
            event: "injuries_fixture_not_matched",
            league: ref.league,
            kickoffAt: ref.kickoffAt,
            homeTeam: ref.homeTeam,
            awayTeam: ref.awayTeam,
          })
        );
        throw injuriesFixtureNotMatched(ref);
      }
      const injuries = await getInjuries({ fixtureId: match.fixture.id });
      const home: NormalizedInjury[] = [];
      const away: NormalizedInjury[] = [];
      for (const inj of injuries) {
        const teamCanon = canonicalizeOrPassthrough(inj.team.name, ref.league);
        const normalized = toNormalizedInjury(inj);
        if (teamCanon === ref.homeTeam) home.push(normalized);
        else if (teamCanon === ref.awayTeam) away.push(normalized);
        // else: ignore — injury attached to a team not in this fixture
      }
      return { home, away };
    } catch (err) {
      if (err instanceof SportsDataTransientError) throw err;
      wrapApiFootballError(err, "getInjuriesByFixture", { ref });
    }
  }

  async getInjuriesByTeam(
    team: string,
    league: SupportedLeague
  ): Promise<NormalizedInjury[]> {
    if (league === "world_cup") {
      throw new SportsDataUnsupportedError(
        WORLD_CUP_NO_INJURIES,
        PROVIDER_NAME,
        "getInjuriesByTeam"
      );
    }
    try {
      const teamId = await resolveApiFootballTeamId(
        team,
        league,
        "getInjuriesByTeam"
      );
      const injuries = await getInjuries({ teamId });
      return injuries.map(toNormalizedInjury);
    } catch (err) {
      if (err instanceof SportsDataTransientError) throw err;
      wrapApiFootballError(err, "getInjuriesByTeam", { team, league });
    }
  }

  async getLineups(ref: FixtureRef): Promise<NormalizedLineup | undefined> {
    try {
      const leagueId = API_FOOTBALL_LEAGUE_IDS[ref.league];
      const season = seasonForDate(ref.league, ref.kickoffAt.slice(0, 10));
      const candidates = await getFixturesByDate(
        ref.kickoffAt.slice(0, 10),
        leagueId,
        season
      );
      const match = candidates.find(
        (f) =>
          canonicalizeOrPassthrough(f.teams.home.name, ref.league) ===
            ref.homeTeam &&
          canonicalizeOrPassthrough(f.teams.away.name, ref.league) ===
            ref.awayTeam
      );
      if (!match) return undefined;
      const lineups = await getLineups(match.fixture.id);
      const homeLineup = lineups.find(
        (l) =>
          canonicalizeOrPassthrough(l.team.name, ref.league) === ref.homeTeam
      );
      const awayLineup = lineups.find(
        (l) =>
          canonicalizeOrPassthrough(l.team.name, ref.league) === ref.awayTeam
      );
      // XI vazio de um lado = escalação ainda não publicada (#619).
      if (
        !homeLineup ||
        !awayLineup ||
        homeLineup.startXI.length === 0 ||
        awayLineup.startXI.length === 0
      ) {
        return undefined;
      }
      return {
        fixtureId: compositeFixtureKey(ref),
        home: toNormalizedTeamLineup(homeLineup, ref.league),
        away: toNormalizedTeamLineup(awayLineup, ref.league),
      };
    } catch (err) {
      wrapApiFootballError(err, "getLineups", { ref });
    }
  }

  async getTeamForm(
    team: string,
    league: SupportedLeague,
    last: number
  ): Promise<NormalizedFixture[]> {
    try {
      const teamId = await resolveApiFootballTeamId(
        team,
        league,
        "getTeamForm"
      );
      const fixtures = await getTeamForm(teamId, last);
      // Map to normalized; keep only finished games (form analysis). Amistosos
      // continuam aqui (marcados em `competition`) porque o descanso precisa deles;
      // quem monta linha de forma tira com withoutFriendlies (#618).
      return fixtures
        .map((f) => ({
          ...toNormalizedFixture(f, league),
          competition: toFixtureCompetition(f),
        }))
        .filter((f) => f.status === "finished");
    } catch (err) {
      if (err instanceof SportsDataTransientError) throw err;
      wrapApiFootballError(err, "getTeamForm", { team, league, last });
    }
  }

  async getUpcomingTeamFixtures(
    team: string,
    league: SupportedLeague,
    next: number
  ): Promise<UpcomingTeamFixture[]> {
    try {
      const teamId = await resolveApiFootballTeamId(
        team,
        league,
        "getUpcomingTeamFixtures"
      );
      const fixtures = await getTeamUpcoming(teamId, next);
      return fixtures
        .filter((f) => {
          const status = mapStatusToNormalized(f.fixture.status.short);
          return status !== "cancelled" && status !== "postponed";
        })
        .map((f) => toUpcomingTeamFixture(f, league));
    } catch (err) {
      if (err instanceof SportsDataTransientError) throw err;
      wrapApiFootballError(err, "getUpcomingTeamFixtures", {
        team,
        league,
        next,
      });
    }
  }

  async getTopScorers(league: SupportedLeague): Promise<NormalizedTopScorer[]> {
    try {
      const rows = await getTopScorers(
        API_FOOTBALL_LEAGUE_IDS[league],
        currentSeasonByLeague(league)
      );
      return rows.flatMap((row) => toNormalizedTopScorer(row, league));
    } catch (err) {
      if (err instanceof SportsDataTransientError) throw err;
      wrapApiFootballError(err, "getTopScorers", { league });
    }
  }
}

// Internal exports for unit tests.
export const __testing = {
  toNormalizedFixture,
  toFixtureCompetition,
  toNormalizedFixtureResult,
  toNormalizedFixtureEvents,
  toNormalizedStanding,
  toNormalizedInjury,
  toNormalizedTeamLineup,
  toUpcomingTeamFixture,
  toNormalizedTopScorer,
  mapStatusToNormalized,
  resolveApiFootballTeamId,
  seasonForApiFootballLeagueId,
  wrapApiFootballError,
};
export { canonicalizeTeamName };
