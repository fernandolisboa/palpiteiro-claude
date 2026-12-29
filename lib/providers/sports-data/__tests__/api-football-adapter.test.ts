import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { inMemoryCache } from "@/lib/cache/in-memory";
import {
  ApiFootballAdapter,
  __testing,
} from "@/lib/providers/sports-data/api-football/adapter";
import { __resetApiFootballAvailabilityForTesting } from "@/lib/providers/sports-data/api-football/availability";
import {
  ApiFootballHttpError,
  ApiFootballSchemaError,
  ApiFootballTimeoutError,
} from "@/lib/providers/sports-data/api-football/errors";
import type {
  ApiFootballFixture,
  ApiFootballFixtureEvent,
  ApiFootballInjury,
  ApiFootballLineup,
  ApiFootballStandings,
} from "@/lib/providers/sports-data/api-football/schemas";
import {
  FixtureItemSchema,
  StandingsItemSchema,
} from "@/lib/providers/sports-data/api-football/schemas";
import { API_FOOTBALL_TEAM_IDS } from "@/lib/providers/sports-data/api-football/team-ids";
import {
  SportsDataNotFoundError,
  SportsDataTransientError,
  SportsDataUnsupportedError,
  type FixtureRef,
} from "@/lib/providers/sports-data/types";

const {
  toNormalizedFixture,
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
} = __testing;

// ─── Synthetic API-Football payloads ────────────────────────────────────────

function makeFixture(
  overrides: Partial<ApiFootballFixture> = {}
): ApiFootballFixture {
  const defaults: ApiFootballFixture = {
    fixture: {
      id: 12345,
      date: "2026-05-15T19:00:00+00:00",
      timestamp: Math.floor(Date.parse("2026-05-15T19:00:00Z") / 1000),
      timezone: "UTC",
      status: { long: "Not Started", short: "NS", elapsed: null },
      venue: { id: 1, name: "Maracanã", city: "Rio de Janeiro" },
    },
    league: {
      id: 71,
      name: "Serie A",
      country: "Brazil",
      season: 2026,
      round: "Regular Season - 5",
    },
    teams: {
      home: { id: 127, name: "Flamengo", winner: null },
      away: { id: 124, name: "Fluminense", winner: null },
    },
    goals: { home: null, away: null },
    score: {
      halftime: { home: null, away: null },
      fulltime: { home: null, away: null },
      extratime: null,
      penalty: null,
    },
  };
  return { ...defaults, ...overrides };
}

// ─── Normalization helpers ──────────────────────────────────────────────────

describe("mapStatusToNormalized", () => {
  it("scheduled codes map to scheduled", () => {
    expect(mapStatusToNormalized("NS")).toBe("scheduled");
    expect(mapStatusToNormalized("TBD")).toBe("scheduled");
  });
  it("live codes map to live", () => {
    expect(mapStatusToNormalized("1H")).toBe("live");
    expect(mapStatusToNormalized("2H")).toBe("live");
    expect(mapStatusToNormalized("HT")).toBe("live");
  });
  it("finished codes map to finished", () => {
    expect(mapStatusToNormalized("FT")).toBe("finished");
    expect(mapStatusToNormalized("AET")).toBe("finished");
  });
  it("postponed / cancelled map correctly", () => {
    expect(mapStatusToNormalized("PST")).toBe("postponed");
    expect(mapStatusToNormalized("CANC")).toBe("cancelled");
    expect(mapStatusToNormalized("ABD")).toBe("postponed");
  });
});

describe("W.O. e jogo interrompido (#690)", () => {
  const withStatus = (short: string) => {
    const base = makeFixture();
    return makeFixture({
      fixture: {
        ...base.fixture,
        status: { long: short, short, elapsed: null },
      },
      goals: { home: 3, away: 0 },
    });
  };

  it.each(["AWD", "WO"])("%s vira encerrado por W.O.", (short) => {
    expect(toNormalizedFixture(withStatus(short), "brasileirao_a")).toMatchObject(
      { status: "finished", awarded: true },
    );
    expect(toNormalizedFixtureResult(withStatus(short))).toMatchObject({
      status: "finished",
      awarded: true,
    });
  });

  it("jogo normal não carrega o campo", () => {
    expect(
      toNormalizedFixture(withStatus("FT"), "brasileirao_a"),
    ).not.toHaveProperty("awarded");
  });

  it("interrompido (ABD) conta como adiado na lista e na liquidação; cancelado segue cancelado", () => {
    expect(toNormalizedFixture(withStatus("ABD"), "brasileirao_a").status).toBe("postponed");
    expect(toNormalizedFixtureResult(withStatus("ABD")).status).toBe("postponed");
    expect(toNormalizedFixtureResult(withStatus("CANC")).status).toBe("cancelled");
  });
});

describe("toNormalizedFixture", () => {
  it("produces a composite id and canonical team names", () => {
    const f = makeFixture();
    const n = toNormalizedFixture(f, "brasileirao_a");
    expect(n.id).toBe(
      "brasileirao_a:2026-05-15T19:00:00.000Z:CR Flamengo:Fluminense FC"
    );
    expect(n.league).toBe("brasileirao_a");
    expect(n.homeTeam).toBe("CR Flamengo");
    expect(n.awayTeam).toBe("Fluminense FC");
    expect(n.status).toBe("scheduled");
    expect(n.venue).toBe("Maracanã");
    expect(n.round).toBe("Regular Season - 5");
    expect(n.score).toEqual({ home: null, away: null });
    expect(n.kickoffTimestampMs).toBe(Date.parse("2026-05-15T19:00:00Z"));
  });

  it("round ausente/nulo no payload → undefined (#529)", () => {
    const f = makeFixture();
    const n = toNormalizedFixture(
      { ...f, league: { ...f.league, round: null } },
      "copa_libertadores"
    );
    expect(n.round).toBeUndefined();
  });

  it("logo do time vira homeCrestUrl/awayCrestUrl (#578)", () => {
    const f = makeFixture();
    const n = toNormalizedFixture(
      {
        ...f,
        teams: {
          home: { ...f.teams.home, logo: "https://media.api-sports.io/football/teams/127.png" },
          away: { ...f.teams.away, logo: "https://media-4.api-sports.io/football/teams/124.png" },
        },
      },
      "brasileirao_a",
    );
    expect(n.homeCrestUrl).toBe("https://media.api-sports.io/football/teams/127.png");
    expect(n.awayCrestUrl).toBe("https://media-4.api-sports.io/football/teams/124.png");
    // O escudo nunca entra na chave.
    expect(n.id).toBe("brasileirao_a:2026-05-15T19:00:00.000Z:CR Flamengo:Fluminense FC");
  });

  it("logo ausente ou inválido não quebra o parse e não cria a chave (#578)", () => {
    const f = makeFixture();
    const parsed = FixtureItemSchema.safeParse({
      ...f,
      teams: {
        home: { ...f.teams.home, logo: "https://media.api-sports.io/football/bookmakers/8.png" },
        away: { ...f.teams.away, logo: null },
      },
    });
    expect(parsed.success).toBe(true);
    const n = toNormalizedFixture(parsed.data!, "brasileirao_a");
    expect("homeCrestUrl" in n).toBe(false);
    expect("awayCrestUrl" in n).toBe(false);
    expect("homeCrestUrl" in toNormalizedFixture(makeFixture(), "brasileirao_a")).toBe(false);
  });

  it("passes through provider team name when no canonical match exists", () => {
    const f = makeFixture({
      teams: {
        home: {
          id: 99,
          name: "MysteryTeamThatDoesNotMatchAnyCanonical",
          winner: null,
        },
        away: { id: 124, name: "Fluminense", winner: null },
      },
    });
    const n = toNormalizedFixture(f, "brasileirao_a");
    expect(n.homeTeam).toBe("MysteryTeamThatDoesNotMatchAnyCanonical");
    expect(n.awayTeam).toBe("Fluminense FC");
  });
});

describe("toNormalizedFixtureResult", () => {
  it("uses score.fulltime (90'), ignoring extra time on knockouts", () => {
    // A knockout that went to extra time: goals (final) = 3-2 incl. ET, but the
    // 90' regulation score was 1-1 → over/under must settle on 1-1 (2 goals).
    const f = makeFixture({
      fixture: {
        id: 999,
        date: "2026-07-10T19:00:00+00:00",
        timestamp: Math.floor(Date.parse("2026-07-10T19:00:00Z") / 1000),
        timezone: "UTC",
        status: {
          long: "Match Finished After Extra Time",
          short: "AET",
          elapsed: 120,
        },
        venue: { id: 1, name: "Stadium", city: "City" },
      },
      goals: { home: 3, away: 2 },
      score: {
        halftime: { home: 0, away: 1 },
        fulltime: { home: 1, away: 1 },
        extratime: { home: 2, away: 1 },
        penalty: null,
      },
    });
    const r = toNormalizedFixtureResult(f);
    expect(r.status).toBe("finished");
    expect(r.regulationScore).toEqual({ home: 1, away: 1 });
  });

  it("returns null regulationScore when the 90' score isn't available yet", () => {
    const r = toNormalizedFixtureResult(makeFixture());
    expect(r.status).toBe("scheduled");
    expect(r.regulationScore).toBeNull();
  });
});

// ─── Fixture events normalization (#290 scorer/assist) ───────────────────────

function ev(
  overrides: Partial<ApiFootballFixtureEvent>
): ApiFootballFixtureEvent {
  return {
    time: { elapsed: 23, extra: null },
    team: { id: 127, name: "Flamengo" },
    player: { id: 1, name: "Player One" },
    assist: { id: null, name: null },
    type: "Goal",
    detail: "Normal Goal",
    ...overrides,
  };
}

describe("toNormalizedFixtureEvents", () => {
  const finished = makeFixture({
    fixture: {
      id: 999,
      date: "2026-05-15T19:00:00+00:00",
      timestamp: Math.floor(Date.parse("2026-05-15T19:00:00Z") / 1000),
      timezone: "UTC",
      status: { long: "Match Finished", short: "FT", elapsed: 90 },
      venue: { id: 1, name: "Maracanã", city: "Rio de Janeiro" },
    },
  });

  it("credits a normal regulation goal to the scorer", () => {
    const r = toNormalizedFixtureEvents(finished, [
      ev({
        player: { id: 10, name: "Pedro" },
        time: { elapsed: 33, extra: null },
      }),
    ]);
    expect(r.eventsAvailable).toBe(true);
    expect(r.goals).toHaveLength(1);
    expect(r.goals[0]).toMatchObject({
      playerId: 10,
      playerName: "Pedro",
      isOwnGoal: false,
      isPenalty: false,
      isRegulation: true,
    });
  });

  it("marks own goals (does NOT credit) and skips their assist", () => {
    const r = toNormalizedFixtureEvents(finished, [
      ev({
        player: { id: 5, name: "Defender" },
        assist: { id: 7, name: "Crosser" },
        detail: "Own Goal",
      }),
    ]);
    expect(r.goals).toHaveLength(1);
    expect(r.goals[0]?.isOwnGoal).toBe(true);
    // Own goal has no creditable assist.
    expect(r.assists).toHaveLength(0);
  });

  it("credits a penalty goal (isPenalty=true, still a goal)", () => {
    const r = toNormalizedFixtureEvents(finished, [
      ev({ player: { id: 11, name: "Striker" }, detail: "Penalty" }),
    ]);
    expect(r.goals).toHaveLength(1);
    expect(r.goals[0]?.isPenalty).toBe(true);
    expect(r.goals[0]?.isOwnGoal).toBe(false);
  });

  it("excludes a missed penalty (not a goal)", () => {
    const r = toNormalizedFixtureEvents(finished, [
      ev({ detail: "Missed Penalty" }),
    ]);
    expect(r.goals).toHaveLength(0);
  });

  it("flags shootout kicks (comments 'Penalty Shootout') as non-regulation, even at elapsed <= 90", () => {
    const r = toNormalizedFixtureEvents(finished, [
      ev({
        player: { id: 11, name: "Striker" },
        detail: "Penalty",
        comments: "Penalty Shootout",
        time: { elapsed: 90, extra: null },
      }),
    ]);
    expect(r.goals).toHaveLength(1);
    expect(r.goals[0]?.isRegulation).toBe(false);
  });

  it("flags extra-time goals (elapsed > 90) as non-regulation", () => {
    const r = toNormalizedFixtureEvents(finished, [
      ev({ time: { elapsed: 105, extra: null } }),
    ]);
    expect(r.goals).toHaveLength(1);
    expect(r.goals[0]?.isRegulation).toBe(false);
  });

  it("treats minute 90 (+ stoppage) as regulation", () => {
    const r = toNormalizedFixtureEvents(finished, [
      ev({ time: { elapsed: 90, extra: 4 } }),
    ]);
    expect(r.goals[0]?.isRegulation).toBe(true);
  });

  it("records an assist on a non-own-goal", () => {
    const r = toNormalizedFixtureEvents(finished, [
      ev({
        player: { id: 9, name: "Scorer" },
        assist: { id: 8, name: "Passer" },
      }),
    ]);
    expect(r.assists).toHaveLength(1);
    expect(r.assists[0]).toMatchObject({ playerId: 8, playerName: "Passer" });
  });

  it("drops non-Goal events (cards, subs)", () => {
    const r = toNormalizedFixtureEvents(finished, [
      ev({ type: "Card", detail: "Yellow Card" }),
      ev({ type: "subst", detail: "Substitution 1" }),
    ]);
    expect(r.goals).toHaveLength(0);
  });

  it("gol sem nome do jogador fica (é o que diz quem marcou primeiro)", () => {
    const r = toNormalizedFixtureEvents(finished, [
      ev({ player: { id: null, name: null } }),
    ]);
    expect(r.goals).toHaveLength(1);
    expect(r.goals[0]).toMatchObject({ playerName: null, teamSide: "home" });
  });

  it("gol sem o time informado: lado nulo, nunca um palpite de visitante", () => {
    const r = toNormalizedFixtureEvents(finished, [
      ev({ team: { id: null, name: null } as unknown as ApiFootballFixtureEvent["team"] }),
      ev({ team: { id: 999_999, name: "Outro" } }),
    ]);
    expect(r.goals.map((g) => g.teamSide)).toEqual([null, null]);
  });

  it("eventsAvailable=false when the fixture isn't finished", () => {
    const r = toNormalizedFixtureEvents(makeFixture(), [
      ev({ player: { id: 1, name: "Player" } }),
    ]);
    expect(r.eventsAvailable).toBe(false);
  });
});

// ─── Standings normalization ────────────────────────────────────────────────

function makeStandings(): ApiFootballStandings {
  return {
    league: {
      id: 71,
      name: "Serie A",
      country: "Brazil",
      season: 2026,
      standings: [
        [
          {
            rank: 1,
            team: { id: 127, name: "Flamengo" },
            points: 30,
            goalsDiff: 15,
            group: "Serie A",
            form: "WWDWW",
            status: "same",
            description: null,
            all: {
              played: 12,
              win: 9,
              draw: 3,
              lose: 0,
              goals: { for: 25, against: 10 },
            },
            home: {
              played: 6,
              win: 5,
              draw: 1,
              lose: 0,
              goals: { for: 15, against: 5 },
            },
            away: {
              played: 6,
              win: 4,
              draw: 2,
              lose: 0,
              goals: { for: 10, against: 5 },
            },
            update: "2026-05-13T00:00:00+00:00",
          },
        ],
      ],
    },
  };
}

describe("toNormalizedStanding", () => {
  it("normalizes a single-table standing", () => {
    const s = toNormalizedStanding(makeStandings(), "brasileirao_a");
    expect(s.league).toBe("brasileirao_a");
    expect(s.tables).toHaveLength(1);
    const first = s.tables[0]!;
    expect(first.group).toBe("Serie A");
    expect(first.teams).toHaveLength(1);
    expect(first.teams[0]).toMatchObject({
      position: 1,
      team: "CR Flamengo",
      played: 12,
      won: 9,
      draw: 3,
      lost: 0,
      goalsFor: 25,
      goalsAgainst: 10,
      points: 30,
    });
    expect(first.teams[0]?.homeSplit).toEqual({
      played: 6,
      wins: 5,
      draws: 1,
      losses: 0,
      goalsFor: 15,
      goalsAgainst: 5,
    });
  });
});

// ─── Standings normalization — World Cup groups ─────────────────────────────

function makeWorldCupStandings(): ApiFootballStandings {
  type Row = ApiFootballStandings["league"]["standings"][number][number];
  const row = (rank: number, name: string, group: string): Row => ({
    rank,
    team: { id: rank, name },
    points: 0,
    goalsDiff: 0,
    group,
    form: null,
    status: "same",
    description: null,
    all: { played: 0, win: 0, draw: 0, lose: 0, goals: { for: 0, against: 0 } },
    // Real WC payload: neutral-venue / pre-tournament → null home/away splits.
    home: {
      played: null,
      win: null,
      draw: null,
      lose: null,
      goals: { for: null, against: null },
    },
    away: {
      played: null,
      win: null,
      draw: null,
      lose: null,
      goals: { for: null, against: null },
    },
    update: "2026-06-11T00:00:00+00:00",
  });
  return {
    league: {
      id: 1,
      name: "World Cup",
      country: "World",
      season: 2026,
      standings: [
        [row(1, "Mexico", "Group A"), row(2, "South Africa", "Group A")],
        [row(1, "Brazil", "Group B"), row(2, "Morocco", "Group B")],
        // 2026 format: a 13th table ranking the third-placed teams.
        [row(3, "Mexico", "Ranking of third-placed teams")],
      ],
    },
  };
}

describe("toNormalizedStanding — World Cup groups", () => {
  it("maps each group (incl. the third-placed ranking) to its own table", () => {
    const s = toNormalizedStanding(makeWorldCupStandings(), "world_cup");
    expect(s.league).toBe("world_cup");
    expect(s.tables).toHaveLength(3);
    expect(s.tables.map((t) => t.group)).toEqual([
      "Group A",
      "Group B",
      "Ranking of third-placed teams",
    ]);
    expect(s.tables[0]?.teams.map((t) => t.team)).toEqual([
      "Mexico",
      "South Africa",
    ]);
    // Null home/away splits are omitted (both optional), not emitted as nulls.
    expect(s.tables[0]?.teams[0]?.homeSplit).toBeUndefined();
    expect(s.tables[0]?.teams[0]?.awaySplit).toBeUndefined();
  });

  it("schema accepts null home/away splits (WC neutral-venue payload)", () => {
    const raw = {
      league: {
        id: 1,
        name: "World Cup",
        country: "World",
        season: 2026,
        standings: [
          [
            {
              rank: 1,
              team: { id: 16, name: "Mexico" },
              points: 0,
              goalsDiff: 0,
              group: "Group A",
              form: null,
              status: "same",
              description: "Playoffs",
              all: {
                played: 0,
                win: 0,
                draw: 0,
                lose: 0,
                goals: { for: 0, against: 0 },
              },
              home: {
                played: null,
                win: null,
                draw: null,
                lose: null,
                goals: { for: null, against: null },
              },
              away: {
                played: null,
                win: null,
                draw: null,
                lose: null,
                goals: { for: null, against: null },
              },
              update: "2026-05-26T00:00:00+00:00",
            },
          ],
        ],
      },
    };
    expect(() => StandingsItemSchema.parse(raw)).not.toThrow();
  });
});

// ─── Injury normalization ───────────────────────────────────────────────────

function makeInjury(
  overrides: Partial<ApiFootballInjury["player"]> = {}
): ApiFootballInjury {
  return {
    player: {
      id: 1,
      name: "Test Player",
      photo: null,
      type: "Missing Fixture",
      reason: "Knee injury",
      ...overrides,
    },
    team: { id: 127, name: "Flamengo" },
    fixture: { id: 12345 },
    league: { id: 71, season: 2026 },
  };
}

describe("toNormalizedInjury", () => {
  it("maps Missing Fixture + Knee -> injured (com proveniência source:official, #226)", () => {
    const n = toNormalizedInjury(makeInjury());
    expect(n).toEqual({
      // #619: id no mesmo formato da escalação, pro cruzamento desfalcado ↔ XI.
      player: { name: "Test Player", providerPlayerId: "api-football:1" },
      type: "injury",
      reason: "Knee injury",
      status: "injured",
      // Proveniência (ADR 0026, #226): API-Football é fonte oficial estruturada.
      source: "official",
    });
  });
  it("maps Questionable -> doubtful", () => {
    const n = toNormalizedInjury(
      makeInjury({ type: "Questionable", reason: "Doubtful" })
    );
    expect(n.status).toBe("doubtful");
    expect(n.type).toBe("injury");
  });
  it("maps Card -> suspended (type=suspension)", () => {
    const n = toNormalizedInjury(
      makeInjury({ type: "Missing Fixture", reason: "Red card" })
    );
    expect(n.status).toBe("suspended");
    expect(n.type).toBe("suspension");
  });
});

// ─── Lineup normalization ───────────────────────────────────────────────────

function makeLineup(): ApiFootballLineup {
  return {
    team: { id: 127, name: "Flamengo" },
    formation: "4-3-3",
    startXI: [
      { player: { id: 1, name: "GK", number: 1, pos: "G", grid: "1:1" } },
      { player: { id: 2, name: "RB", number: 2, pos: "D", grid: "2:4" } },
      { player: { id: 3, name: "CM", number: 8, pos: "M", grid: "3:2" } },
      { player: { id: 4, name: "ST", number: 9, pos: "F", grid: "4:2" } },
    ],
    substitutes: [
      { player: { id: 11, name: "Sub1", number: 12, pos: null, grid: null } },
    ],
    coach: null,
  };
}

describe("toUpcomingTeamFixture (#617)", () => {
  it("competição e fase crus, times canônicos pela liga analisada", () => {
    const f = makeFixture({
      league: {
        id: 13,
        name: "CONMEBOL Libertadores",
        country: "World",
        season: 2026,
        round: "Semi-finals",
      },
    });
    expect(toUpcomingTeamFixture(f, "brasileirao_a")).toEqual({
      kickoffAt: "2026-05-15T19:00:00.000Z",
      kickoffTimestampMs: Date.parse("2026-05-15T19:00:00Z"),
      homeTeam: "CR Flamengo",
      awayTeam: "Fluminense FC",
      competition: "CONMEBOL Libertadores",
      round: "Semi-finals",
    });
  });

  it("round nulo → sem round", () => {
    const f = makeFixture();
    const u = toUpcomingTeamFixture(
      { ...f, league: { ...f.league, round: null } },
      "brasileirao_a"
    );
    expect(u.round).toBeUndefined();
  });
});

describe("toNormalizedTopScorer (#617)", () => {
  it("1ª linha de statistics: time canônico e gols", () => {
    expect(
      toNormalizedTopScorer(
        {
          player: { id: 1, name: "P. Atacante" },
          statistics: [
            { team: { id: 127, name: "Flamengo" }, goals: { total: 12 } },
          ],
        },
        "brasileirao_a"
      )
    ).toEqual([
      { player: { name: "P. Atacante" }, team: "CR Flamengo", goals: 12 },
    ]);
  });

  it("sem statistics ou gols nulos → fora", () => {
    expect(
      toNormalizedTopScorer(
        { player: { name: "X" }, statistics: [] },
        "brasileirao_a"
      )
    ).toEqual([]);
    expect(
      toNormalizedTopScorer(
        {
          player: { name: "X" },
          statistics: [{ team: { name: "Flamengo" }, goals: { total: null } }],
        },
        "brasileirao_a"
      )
    ).toEqual([]);
  });
});

describe("toNormalizedTeamLineup", () => {
  it("normalizes starters with role labels and bench", () => {
    const t = toNormalizedTeamLineup(makeLineup(), "brasileirao_a");
    expect(t.team).toBe("CR Flamengo");
    expect(t.formation).toBe("4-3-3");
    expect(t.starters).toHaveLength(4);
    expect(t.starters[0]).toEqual({
      name: "GK",
      shirtNumber: 1,
      position: "GK",
      providerPlayerId: "api-football:1",
    });
    expect(t.starters[1]).toEqual({
      name: "RB",
      shirtNumber: 2,
      position: "DEF",
      providerPlayerId: "api-football:2",
    });
    expect(t.starters[2]).toEqual({
      name: "CM",
      shirtNumber: 8,
      position: "MID",
      providerPlayerId: "api-football:3",
    });
    expect(t.starters[3]).toEqual({
      name: "ST",
      shirtNumber: 9,
      position: "FWD",
      providerPlayerId: "api-football:4",
    });
    expect(t.bench).toHaveLength(1);
    expect(t.bench?.[0]?.position).toBeUndefined();
    expect(t.bench?.[0]?.providerPlayerId).toBe("api-football:11");
  });

  it("id nulo do jogador → sem providerPlayerId (#619)", () => {
    const lineup = makeLineup();
    lineup.startXI[0] = {
      player: { id: null, name: "GK", number: 1, pos: "G", grid: "1:1" },
    };
    const t = toNormalizedTeamLineup(lineup, "brasileirao_a");
    expect(t.starters[0]).not.toHaveProperty("providerPlayerId");
    expect(t.starters[1]?.providerPlayerId).toBe("api-football:2");
  });
});

describe("ApiFootballAdapter.getLineups — XI vazio não é escalação publicada (#619)", () => {
  const ref: FixtureRef = {
    league: "brasileirao_a",
    kickoffAt: "2026-05-15T19:00:00.000Z",
    homeTeam: "CR Flamengo",
    awayTeam: "Fluminense FC",
  };
  const fixturesKey =
    "sports-data:api-football:fixtures:date:2026-05-15:league:71:season:2026";
  const lineupsKey = "sports-data:api-football:fixtures:lineups:fixture:12345";
  const away = (startXI: ApiFootballLineup["startXI"]): ApiFootballLineup => ({
    ...makeLineup(),
    team: { id: 124, name: "Fluminense" },
    startXI,
  });

  beforeEach(async () => {
    // Mesmo truque do teste de desfalques: cache em memória no lugar do HTTP.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-08T12:00:00.000Z"));
    await inMemoryCache.set(fixturesKey, { response: [makeFixture()] }, 60_000);
  });
  afterEach(async () => {
    await inMemoryCache.delete(fixturesKey);
    await inMemoryCache.delete(lineupsKey);
    vi.useRealTimers();
  });

  it("um lado com startXI vazio → undefined", async () => {
    await inMemoryCache.set(
      lineupsKey,
      { response: [makeLineup(), away([])] },
      60_000
    );
    expect(await new ApiFootballAdapter().getLineups(ref)).toBeUndefined();
  });

  it("os dois lados com titulares → escalação", async () => {
    await inMemoryCache.set(
      lineupsKey,
      { response: [makeLineup(), away(makeLineup().startXI)] },
      60_000
    );
    const lineup = await new ApiFootballAdapter().getLineups(ref);
    expect(lineup?.home.starters).toHaveLength(4);
    expect(lineup?.away.starters).toHaveLength(4);
  });
});

// ─── Error mapping ──────────────────────────────────────────────────────────

describe("wrapApiFootballError", () => {
  const ctx = { hint: "test" };

  it("maps 5xx HTTP -> SportsDataTransientError", () => {
    const err = new ApiFootballHttpError(
      "Transient",
      "/fixtures",
      { date: "2026-05-15" },
      503,
      "Service Unavailable"
    );
    expect(() => wrapApiFootballError(err, "getFixturesByDate", ctx)).toThrow(
      SportsDataTransientError
    );
  });

  it("maps 404 HTTP -> SportsDataNotFoundError (no cascade)", () => {
    const err = new ApiFootballHttpError(
      "Not found",
      "/fixtures",
      { id: 1 },
      404,
      "Not Found"
    );
    expect(() => wrapApiFootballError(err, "getFixtureByMatch", ctx)).toThrow(
      SportsDataNotFoundError
    );
  });

  it("maps 429 HTTP -> SportsDataTransientError (rate-limited final)", () => {
    const err = new ApiFootballHttpError(
      "Rate limited",
      "/fixtures",
      {},
      429,
      ""
    );
    expect(() => wrapApiFootballError(err, "getH2H", ctx)).toThrow(
      SportsDataTransientError
    );
  });

  it("maps timeout -> SportsDataTransientError", () => {
    const err = new ApiFootballTimeoutError("/fixtures", {});
    expect(() => wrapApiFootballError(err, "getFixtureByMatch", ctx)).toThrow(
      SportsDataTransientError
    );
  });

  it("maps schema error -> SportsDataTransientError (provider drift)", async () => {
    const { z } = await import("zod");
    const zodErr = (() => {
      const r = z.string().safeParse(123);
      if (r.success) throw new Error("zod did not fail");
      return r.error;
    })();
    const err = new ApiFootballSchemaError(
      "Schema fail",
      "/fixtures",
      {},
      zodErr
    );
    expect(() => wrapApiFootballError(err, "getStandings", ctx)).toThrow(
      SportsDataTransientError
    );
  });

  it("rethrows non-API-Football errors unchanged", () => {
    const original = new TypeError("Network down");
    expect(() => wrapApiFootballError(original, "getH2H", ctx)).toThrow(
      TypeError
    );
  });
});

// ─── Season helper ──────────────────────────────────────────────────────────
// The adapter's free `getFixturesByDate` falls back to the per-league season
// logic in leagues.ts (Brasileirão calendar-year, Champions cross-year) via
// `seasonForApiFootballLeagueId`. These tests pin the boundary months that
// matter: January for Brasileirão (new season) and July/August for Champions.

describe("seasonForApiFootballLeagueId — Brasileirão (id 71)", () => {
  it("January → current year (the league kicks off in late January)", () => {
    expect(seasonForApiFootballLeagueId(71, "2027-01-27")).toBe(2027);
  });

  it("December → current year (last round)", () => {
    expect(seasonForApiFootballLeagueId(71, "2026-12-02")).toBe(2026);
  });
});

describe("seasonForApiFootballLeagueId — Champions League (id 2)", () => {
  it("July → current year (qualifiers of the new season)", () => {
    expect(seasonForApiFootballLeagueId(2, "2026-07-15")).toBe(2026);
  });

  it("August → current year (new season starts)", () => {
    expect(
      seasonForApiFootballLeagueId(2, "2026-08-15")
    ).toBe(2026);
  });

  it("January → previous year (season started prior August)", () => {
    expect(
      seasonForApiFootballLeagueId(2, "2026-01-15")
    ).toBe(2025);
  });
});

describe("seasonForApiFootballLeagueId — unmapped id", () => {
  it("throws so callers can't silently use a wrong season", () => {
    expect(() =>
      seasonForApiFootballLeagueId(999999, "2026-05-15")
    ).toThrow(/No SupportedLeague mapped/);
  });
});

// ─── Team-ID resolution ──────────────────────────────────────────────────────

describe("resolveApiFootballTeamId", () => {
  it("throws SportsDataTransientError for an unmapped name (cascade signal)", async () => {
    await expect(
      resolveApiFootballTeamId("Unmapped Test FC", "brasileirao_a", "getH2H")
    ).rejects.toThrow(SportsDataTransientError);
  });

  it("returns the mapped id for a canonical team", async () => {
    await expect(
      resolveApiFootballTeamId("CR Flamengo", "brasileirao_a", "getH2H")
    ).resolves.toBe(API_FOOTBALL_TEAM_IDS.brasileirao_a["CR Flamengo"]);
  });

  it("throws when the canonical name isn't in the populated map", async () => {
    (API_FOOTBALL_TEAM_IDS.brasileirao_a as Record<string, number>)[
      "CR Flamengo"
    ] = 127;
    await expect(
      resolveApiFootballTeamId("Unknown FC", "brasileirao_a", "getH2H")
    ).rejects.toThrow(SportsDataTransientError);
  });
});

// ─── Team-ID resolution em runtime (copas, ADR 0045 emenda 2026-09-27) ──────

function teamsEnvelope(teams: Array<{ id: number; name: string }>): unknown {
  return {
    get: "teams",
    parameters: {},
    errors: [],
    results: teams.length,
    paging: { current: 1, total: 1 },
    response: teams.map((team) => ({ team, venue: {} })),
  };
}

describe("resolveApiFootballTeamId — runtime /teams (copas)", () => {
  const ORIGINAL_KEY = process.env.API_FOOTBALL_KEY;
  // Libertadores 2026: currentSeason → 2026 a partir de fevereiro. Relógio em
  // março e avançando 2 min por teste: o throttle do client (8 req/min) é de
  // módulo e lê Date.now, então timestamps congelados — ou no futuro dos testes
  // seguintes (maio) — travariam as requests do resto do arquivo.
  const cacheKey = "sports-data:api-football:teams:league:13:season:2026";
  let clock = Date.parse("2026-03-10T12:00:00.000Z");

  beforeEach(async () => {
    process.env.API_FOOTBALL_KEY = "test-key";
    await inMemoryCache.delete(cacheKey);
    __resetApiFootballAvailabilityForTesting();
    vi.useFakeTimers();
    clock += 2 * 60 * 1000;
    vi.setSystemTime(new Date(clock));
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await inMemoryCache.delete(cacheKey);
    if (ORIGINAL_KEY === undefined) delete process.env.API_FOOTBALL_KEY;
    else process.env.API_FOOTBALL_KEY = ORIGINAL_KEY;
  });

  it("resolve pelo nome canonicalizado (alias incluso) com UMA chamada cacheada", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(
        teamsEnvelope([
          { id: 127, name: "Flamengo" },
          { id: 450, name: "Estudiantes L.P." },
          { id: 435, name: "River Plate" },
        ])
      )
    );

    await expect(
      resolveApiFootballTeamId("Flamengo", "copa_libertadores", "getH2H")
    ).resolves.toBe(127);
    await expect(
      resolveApiFootballTeamId(
        "Estudiantes de La Plata",
        "copa_libertadores",
        "getH2H"
      )
    ).resolves.toBe(450);
    // Fora da lista canônica: passthrough com o nome da API-Football.
    await expect(
      resolveApiFootballTeamId("River Plate", "copa_libertadores", "getH2H")
    ).resolves.toBe(435);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const url = String(fetchSpy.mock.calls[0]![0]);
    expect(url).toContain("/teams");
    expect(url).toContain("league=13");
    expect(url).toContain("season=2026");
  });

  it("time ausente em /teams → Transient (cascade)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(teamsEnvelope([{ id: 127, name: "Flamengo" }]))
    );
    await expect(
      resolveApiFootballTeamId("Palmeiras", "copa_libertadores", "getTeamForm")
    ).rejects.toThrow(SportsDataTransientError);
  });

  it("nome ambíguo (2 times canonicalizam igual) → Transient, não chuta", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(
        teamsEnvelope([
          { id: 450, name: "Estudiantes L.P." },
          { id: 9999, name: "Estudiantes de La Plata" },
        ])
      )
    );
    await expect(
      resolveApiFootballTeamId(
        "Estudiantes de La Plata",
        "copa_libertadores",
        "getH2H"
      )
    ).rejects.toThrow(SportsDataTransientError);
  });

  it("liga fora de RUNTIME_TEAM_ID_LEAGUES nunca chama /teams", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(
      resolveApiFootballTeamId("Unmapped Test FC", "brasileirao_a", "getH2H")
    ).rejects.toThrow(SportsDataTransientError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("chamadas paralelas numa instância fria compartilham UM /teams", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(
        teamsEnvelope([
          { id: 124, name: "Fluminense" },
          { id: 121, name: "Palmeiras" },
        ])
      )
    );
    await expect(
      Promise.all([
        resolveApiFootballTeamId(
          "Fluminense",
          "copa_libertadores",
          "getTeamForm"
        ),
        resolveApiFootballTeamId(
          "Palmeiras",
          "copa_libertadores",
          "getTeamForm"
        ),
        resolveApiFootballTeamId("Palmeiras", "copa_libertadores", "getH2H"),
      ])
    ).resolves.toEqual([124, 121, 121]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("4xx no /teams chega como Transient pelo método público (cascade)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("forbidden", { status: 403 })
    );
    const a = new ApiFootballAdapter();
    await expect(
      a.getTeamForm("Flamengo", "copa_libertadores", 5)
    ).rejects.toThrow(SportsDataTransientError);
  });

  it("erro de envelope no /teams chega como Transient", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        get: "teams",
        parameters: {},
        errors: { token: "Error/Missing application key." },
        results: 0,
        paging: { current: 1, total: 1 },
        response: [],
      })
    );
    const a = new ApiFootballAdapter();
    await expect(
      a.getInjuriesByTeam("Flamengo", "copa_libertadores")
    ).rejects.toThrow(SportsDataTransientError);
  });

  it("getH2H das copas usa os ids resolvidos em runtime", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes("/teams")) {
          return jsonResponse(
            teamsEnvelope([
              { id: 124, name: "Fluminense" },
              { id: 121, name: "Palmeiras" },
            ])
          );
        }
        return jsonResponse(fixtureEnvelope([]));
      });
    const a = new ApiFootballAdapter();
    await a.getH2H("Fluminense", "Palmeiras", "copa_libertadores", 5);
    const h2hUrl = fetchSpy.mock.calls
      .map((c) => String(c[0]))
      .find((u) => u.includes("headtohead"));
    expect(h2hUrl).toContain("h2h=121-124");
  });
});

// ─── ApiFootballAdapter class — capabilities ────────────────────────────────

describe("ApiFootballAdapter capabilities", () => {
  it("name = api-football; injuries + lineups true; all leagues supported", () => {
    const a = new ApiFootballAdapter();
    expect(a.capabilities.name).toBe("api-football");
    expect(a.capabilities.supportsInjuries).toBe(true);
    expect(a.capabilities.supportsLineups).toBe(true);
    expect(a.capabilities.supportedLeagues.has("brasileirao_a")).toBe(true);
    expect(a.capabilities.supportedLeagues.has("champions_league")).toBe(true);
    expect(a.capabilities.supportedLeagues.has("world_cup")).toBe(true);
  });
});

// ─── Adapter methods — mocked via the underlying free functions ─────────────

vi.mock(
  "@/lib/providers/sports-data/api-football/adapter",
  async (importOriginal) => {
    // Pass-through mock that lets us spy on the free fns from outside while
    // preserving the class definition.
    return await importOriginal();
  }
);

describe("ApiFootballAdapter.getH2H throws when team isn't mapped", () => {
  it("transient error (so FallbackProvider cascades)", async () => {
    const a = new ApiFootballAdapter();
    // Unknown canonical name → resolveTeamId throws Transient (cascade signal).
    await expect(
      a.getH2H("Unmapped Test FC", "Fluminense FC", "brasileirao_a", 5)
    ).rejects.toThrow(SportsDataTransientError);
  });
});

describe("ApiFootballAdapter.getTeamForm throws when team isn't mapped", () => {
  it("transient error", async () => {
    const a = new ApiFootballAdapter();
    await expect(
      a.getTeamForm("Unmapped Test FC", "brasileirao_a", 5)
    ).rejects.toThrow(SportsDataTransientError);
  });
});

describe("ApiFootballAdapter.getInjuriesByTeam throws when team isn't mapped", () => {
  it("transient error", async () => {
    const a = new ApiFootballAdapter();
    await expect(
      a.getInjuriesByTeam("Unmapped Test FC", "brasileirao_a")
    ).rejects.toThrow(SportsDataTransientError);
  });
});

describe("ApiFootballAdapter — World Cup injuries are Unsupported", () => {
  // API-Football has no injury coverage for any WC edition; surfaced as
  // Unsupported so predict.ts records absences_available=false instead of the
  // empty-list "squad fully fit" path. The guard fires even for mapped teams.
  const a = new ApiFootballAdapter();
  const ref: FixtureRef = {
    league: "world_cup",
    kickoffAt: "2026-06-11T19:00:00.000Z",
    homeTeam: "Mexico",
    awayTeam: "South Africa",
  };

  it("getInjuriesByFixture throws SportsDataUnsupportedError", async () => {
    await expect(a.getInjuriesByFixture(ref)).rejects.toThrow(
      SportsDataUnsupportedError
    );
  });

  it("getInjuriesByTeam throws SportsDataUnsupportedError", async () => {
    await expect(a.getInjuriesByTeam("Brazil", "world_cup")).rejects.toThrow(
      SportsDataUnsupportedError
    );
  });
});

// ─── getFixturesBySeason — single competition+season fetch ──────────────────
// Asserts the adapter issues ONE /fixtures?league&season call (no per-day
// iteration) and returns normalized fixtures. We stub global fetch so the
// request layer goes through the real cache/HTTP path but never hits the
// network; the cache key for this league+season is cleared so we observe a
// real fetch, not a cache hit.

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

// Wraps fixtures in the API-Football envelope FixtureEnvelopeSchema requires.
function fixtureEnvelope(response: ApiFootballFixture[]): unknown {
  return {
    get: "fixtures",
    parameters: {},
    errors: [],
    results: response.length,
    paging: { current: 1, total: 1 },
    response,
  };
}

describe("ApiFootballAdapter.getFixturesBySeason", () => {
  const ORIGINAL_KEY = process.env.API_FOOTBALL_KEY;
  // Brasileirão season 2026: deterministic via currentSeasonByLeague (month >= 4
  // in May → 2026). Cache key matches buildCacheKey("/fixtures", {league,season}).
  const cacheKey = "sports-data:api-football:fixtures:league:71:season:2026";

  beforeEach(async () => {
    process.env.API_FOOTBALL_KEY = "test-key";
    await inMemoryCache.delete(cacheKey);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-15T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (ORIGINAL_KEY === undefined) delete process.env.API_FOOTBALL_KEY;
    else process.env.API_FOOTBALL_KEY = ORIGINAL_KEY;
  });

  it("issues a SINGLE /fixtures?league&season call and normalizes fixtures", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse(fixtureEnvelope([makeFixture()])));

    const a = new ApiFootballAdapter();
    const fixtures = await a.getFixturesBySeason("brasileirao_a");

    // Exactly one HTTP call — the whole-competition fetch, not day-by-day.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const calledUrl = String(fetchSpy.mock.calls[0]![0]);
    expect(calledUrl).toContain("/fixtures");
    expect(calledUrl).toContain("league=71");
    expect(calledUrl).toContain("season=2026");
    // No date param: this is the season-wide variant, not getFixturesByDate.
    expect(calledUrl).not.toContain("date=");

    // Output is normalized through the same toNormalizedFixture path.
    expect(fixtures).toHaveLength(1);
    expect(fixtures[0]).toEqual(
      toNormalizedFixture(makeFixture(), "brasileirao_a")
    );
  });

  it("honors an explicit season override on the query", async () => {
    const overrideKey =
      "sports-data:api-football:fixtures:league:71:season:2024";
    await inMemoryCache.delete(overrideKey);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse(fixtureEnvelope([])));

    const a = new ApiFootballAdapter();
    await a.getFixturesBySeason("brasileirao_a", 2024);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]![0])).toContain("season=2024");
  });
});

describe("ApiFootballAdapter.getInjuriesByFixture — logs WARN when fixture not matched", () => {
  const ref: FixtureRef = {
    league: "brasileirao_a",
    kickoffAt: "2026-05-15T19:00:00.000Z",
    homeTeam: "Flamengo",
    awayTeam: "Fluminense FC",
  };

  it("emits injuries_fixture_not_matched and rejects as unavailable", async () => {
    const a = new ApiFootballAdapter();
    // getFixtureByMatch returning undefined simulates canonicalization drift
    // (provider name unmapped) — the line-867 silent-return path.
    vi.spyOn(a, "getFixtureByMatch").mockResolvedValue(undefined);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // Rejeita: "não achei o jogo" não pode virar "nenhuma baixa".
    await expect(a.getInjuriesByFixture(ref)).rejects.toBeInstanceOf(
      SportsDataTransientError,
    );
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(warnSpy.mock.calls[0]![0] as string);
    expect(payload).toEqual({
      event: "injuries_fixture_not_matched",
      league: "brasileirao_a",
      kickoffAt: "2026-05-15T19:00:00.000Z",
      homeTeam: "Flamengo",
      awayTeam: "Fluminense FC",
    });

    warnSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it("emits injuries_fixture_not_matched when the raw re-match misses", async () => {
    // Path 2 (adapter line ~896): getFixtureByMatch succeeds, but the raw
    // getFixturesByDate result has no fixture whose canonicalized team names
    // equal ref.homeTeam/ref.awayTeam, so the native id re-find returns
    // undefined. This is a distinct emission from path 1 — the two log blocks
    // are duplicated inline, so it needs its own coverage.
    //
    // We can't spy on the bare module-level getFixturesByDate the adapter calls
    // internally (ESM same-module binding), so we seed inMemoryCache: the free
    // getFixturesByDate hits the cache first and returns our raw envelope
    // without any HTTP/API key. The clock is pinned so currentSeason (and thus
    // the cache key) is deterministic.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-08T12:00:00.000Z")); // month 6 → season 2026
    const season = 2026;
    const cacheKey = `sports-data:api-football:fixtures:date:2026-05-15:league:71:season:${season}`;
    // Raw fixture whose teams canonicalize to names that do NOT equal the ref,
    // so native.find(...) misses and we fall into the line-896 guard.
    const mismatchedRaw = makeFixture({
      teams: {
        home: { id: 99, name: "Some Other FC", winner: null },
        away: { id: 98, name: "Another Other FC", winner: null },
      },
    });
    await inMemoryCache.set(cacheKey, { response: [mismatchedRaw] }, 60_000);

    const a = new ApiFootballAdapter();
    vi.spyOn(a, "getFixtureByMatch").mockResolvedValue(
      toNormalizedFixture(makeFixture(), "brasileirao_a")
    );
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // Rejeita: "não achei o jogo" não pode virar "nenhuma baixa".
    await expect(a.getInjuriesByFixture(ref)).rejects.toBeInstanceOf(
      SportsDataTransientError,
    );
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(warnSpy.mock.calls[0]![0] as string);
    expect(payload).toEqual({
      event: "injuries_fixture_not_matched",
      league: "brasileirao_a",
      kickoffAt: "2026-05-15T19:00:00.000Z",
      homeTeam: "Flamengo",
      awayTeam: "Fluminense FC",
    });

    await inMemoryCache.delete(cacheKey);
    warnSpy.mockRestore();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
});

// ─── Virada de temporada ─────────────────────────────────────────────────────
// A API-Football filtra por data E temporada. Depois de 1º de janeiro, buscar um jogo
// de dezembro com a temporada de hoje volta vazio: o palpite nunca fecharia.

describe("jogo da temporada passada consultado depois da virada", () => {
  const cacheKey =
    "sports-data:api-football:fixtures:date:2026-12-02:league:71:season:2026";
  const december = makeFixture();
  december.fixture.date = "2026-12-02T22:00:00+00:00";
  december.fixture.timestamp = Date.parse("2026-12-02T22:00:00Z") / 1000;
  december.fixture.status.short = "FT";
  december.teams.home.name = "Santos";
  december.teams.away.name = "Botafogo";
  december.score.fulltime = { home: 4, away: 0 };
  const ref = {
    league: "brasileirao_a" as const,
    kickoffAt: "2026-12-02T22:00:00.000Z",
    homeTeam: "Santos FC",
    awayTeam: "Botafogo FR",
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-05T12:00:00.000Z"));
    // Só a temporada certa está no cache; qualquer outra iria à rede e falharia.
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("sem rede"));
    await inMemoryCache.set(cacheKey, { response: [december] }, 60_000);
  });

  afterEach(async () => {
    await inMemoryCache.delete(cacheKey);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("getFixtureResult acha o placar", async () => {
    const result = await new ApiFootballAdapter().getFixtureResult(ref);
    expect(result?.regulationScore).toEqual({ home: 4, away: 0 });
  });

  it("eventos, escalação e desfalques também buscam 2026", async () => {
    await inMemoryCache.delete(cacheKey);
    process.env.API_FOOTBALL_KEY = "test-key";
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("{}", { status: 404 }));
    const a = new ApiFootballAdapter();
    vi.spyOn(a, "getFixtureByMatch").mockResolvedValue(
      toNormalizedFixture(december, "brasileirao_a")
    );
    for (const call of [
      () => a.getFixtureEvents(ref),
      () => a.getLineups(ref),
      () => a.getInjuriesByFixture(ref),
    ]) {
      fetchSpy.mockClear();
      await call().catch(() => {});
      const url = new URL(String(fetchSpy.mock.calls[0]![0]));
      expect(url.searchParams.get("season")).toBe("2026");
      expect(url.searchParams.get("date")).toBe("2026-12-02");
    }
  });

  it("getFixtureByMatch acha o jogo", async () => {
    const fixture = await new ApiFootballAdapter().getFixtureByMatch(ref);
    expect(fixture?.homeTeam).toBe("Santos FC");
  });
});

// ─── Forma recente por competição (#618) ────────────────────────────────────

describe("toFixtureCompetition (#618)", () => {
  const { toFixtureCompetition } = __testing;
  const league = (id: number, name: string) =>
    makeFixture({
      league: { id, name, country: "Brazil", season: 2026, round: null },
    });

  it("liga suportada carrega a SupportedLeague", () => {
    expect(toFixtureCompetition(league(71, "Serie A"))).toEqual({
      name: "Serie A",
      league: "brasileirao_a",
      friendly: false,
    });
    expect(toFixtureCompetition(league(13, "CONMEBOL Libertadores"))).toEqual({
      name: "CONMEBOL Libertadores",
      league: "copa_libertadores",
      friendly: false,
    });
  });

  it("competição fora do app fica só com o nome do provider", () => {
    expect(toFixtureCompetition(league(73, "Copa Do Brasil"))).toEqual({
      name: "Copa Do Brasil",
      friendly: false,
    });
  });

  it("amistoso de clubes pelo id 667 ou pelo nome", () => {
    expect(toFixtureCompetition(league(667, "Friendlies Clubs")).friendly).toBe(
      true
    );
    expect(toFixtureCompetition(league(9999, "Club Friendlies")).friendly).toBe(
      true
    );
  });

  it("amistoso de seleção (id 10) segue na forma: antes de Copa é quase tudo", () => {
    expect(toFixtureCompetition(league(10, "Friendlies"))).toEqual({
      name: "Friendlies",
      friendly: false,
    });
  });
});

describe("ApiFootballAdapter.getTeamForm — competição de origem (#618)", () => {
  const ORIGINAL_KEY = process.env.API_FOOTBALL_KEY;
  const cacheKey = "sports-data:api-football:fixtures:last:5:team:127";
  const finished = (
    id: number,
    leagueId: number,
    leagueName: string,
    iso: string
  ) =>
    makeFixture({
      fixture: {
        id,
        date: iso,
        timestamp: Math.floor(Date.parse(iso) / 1000),
        timezone: "UTC",
        status: { long: "Match Finished", short: "FT", elapsed: 90 },
        venue: { id: 1, name: "Maracanã", city: "Rio de Janeiro" },
      },
      league: {
        id: leagueId,
        name: leagueName,
        country: "Brazil",
        season: 2026,
        round: null,
      },
      goals: { home: 2, away: 1 },
    });

  beforeEach(async () => {
    process.env.API_FOOTBALL_KEY = "test-key";
    await inMemoryCache.delete(cacheKey);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await inMemoryCache.delete(cacheKey);
    if (ORIGINAL_KEY === undefined) delete process.env.API_FOOTBALL_KEY;
    else process.env.API_FOOTBALL_KEY = ORIGINAL_KEY;
  });

  it("uma chamada /fixtures?team&last; amistoso fica marcado, não some", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(
        fixtureEnvelope([
          finished(1, 71, "Serie A", "2026-05-10T19:00:00Z"),
          finished(2, 73, "Copa Do Brasil", "2026-05-06T22:00:00Z"),
          finished(3, 667, "Friendlies Clubs", "2026-05-02T19:00:00Z"),
        ])
      )
    );
    const a = new ApiFootballAdapter();
    const form = await a.getTeamForm("CR Flamengo", "brasileirao_a", 5);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const url = String(fetchSpy.mock.calls[0]![0]);
    expect(url).toContain("team=127");
    expect(url).toContain("last=5");
    // `league` segue a liga analisada (chave composta igual); a origem vai à parte.
    expect(form.map((f) => f.league)).toEqual([
      "brasileirao_a",
      "brasileirao_a",
      "brasileirao_a",
    ]);
    expect(form.map((f) => f.competition)).toEqual([
      { name: "Serie A", league: "brasileirao_a", friendly: false },
      { name: "Copa Do Brasil", friendly: false },
      { name: "Friendlies Clubs", friendly: true },
    ]);
  });
});

// Por último no arquivo: o relógio avança e o throttle do cliente guarda o instante.
describe("ApiFootballAdapter.getFixtureResult — temporada (#690)", () => {
  it("busca o resultado na temporada da data do jogo, não na de hoje", async () => {
    vi.stubEnv("API_FOOTBALL_KEY", "test-key");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-20T12:00:00Z"));
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            get: "fixtures",
            parameters: {},
            errors: [],
            results: 0,
            paging: { current: 1, total: 1 },
            response: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    try {
      await new ApiFootballAdapter().getFixtureResult({
        league: "champions_league",
        kickoffAt: "2026-05-30T19:00:00.000Z",
        homeTeam: "Arsenal FC",
        awayTeam: "Paris Saint-Germain FC",
      });
      expect(String(fetchSpy.mock.calls[0]![0])).toContain("season=2025");
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      fetchSpy.mockRestore();
    }
  });
});
