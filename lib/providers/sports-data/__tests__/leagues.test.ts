import { describe, expect, it } from "vitest";

import {
  API_FOOTBALL_LEAGUE_IDS,
  FOOTBALL_DATA_ORG_LEAGUE_CODES,
  SUPPORTED_LEAGUES,
  currentSeason,
  seasonForDate,
  type SupportedLeague,
} from "@/lib/providers/sports-data/leagues";

describe("SUPPORTED_LEAGUES", () => {
  it("includes the Brazilian, UEFA, World Cup, European domestic leagues and CONMEBOL cups", () => {
    expect(SUPPORTED_LEAGUES).toEqual([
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
    ]);
  });
});

describe("provider league maps", () => {
  it("API_FOOTBALL_LEAGUE_IDS covers every SupportedLeague", () => {
    for (const l of SUPPORTED_LEAGUES) {
      expect(API_FOOTBALL_LEAGUE_IDS[l]).toBeTypeOf("number");
    }
  });

  it("FOOTBALL_DATA_ORG_LEAGUE_CODES covers every league except the CONMEBOL cups", () => {
    const notServed: SupportedLeague[] = ["copa_libertadores", "copa_sudamericana"];
    for (const l of SUPPORTED_LEAGUES) {
      const code = FOOTBALL_DATA_ORG_LEAGUE_CODES[l];
      if (notServed.includes(l)) {
        expect(code).toBeUndefined();
      } else {
        expect(code).toBeTypeOf("string");
        expect(code?.length).toBeGreaterThan(0);
      }
    }
  });

  it("expected API-Football IDs", () => {
    expect(API_FOOTBALL_LEAGUE_IDS.brasileirao_a).toBe(71);
    expect(API_FOOTBALL_LEAGUE_IDS.champions_league).toBe(2);
    expect(API_FOOTBALL_LEAGUE_IDS.world_cup).toBe(1);
    expect(API_FOOTBALL_LEAGUE_IDS.serie_a).toBe(135);
    expect(API_FOOTBALL_LEAGUE_IDS.bundesliga).toBe(78);
    expect(API_FOOTBALL_LEAGUE_IDS.ligue_1).toBe(61);
    expect(API_FOOTBALL_LEAGUE_IDS.copa_libertadores).toBe(13);
    expect(API_FOOTBALL_LEAGUE_IDS.copa_sudamericana).toBe(11);
    expect(API_FOOTBALL_LEAGUE_IDS.premier_league).toBe(39);
    expect(API_FOOTBALL_LEAGUE_IDS.la_liga).toBe(140);
  });

  it("expected football-data.org codes", () => {
    expect(FOOTBALL_DATA_ORG_LEAGUE_CODES.brasileirao_a).toBe("BSA");
    expect(FOOTBALL_DATA_ORG_LEAGUE_CODES.champions_league).toBe("CL");
    expect(FOOTBALL_DATA_ORG_LEAGUE_CODES.world_cup).toBe("WC");
    expect(FOOTBALL_DATA_ORG_LEAGUE_CODES.serie_a).toBe("SA");
    expect(FOOTBALL_DATA_ORG_LEAGUE_CODES.bundesliga).toBe("BL1");
    expect(FOOTBALL_DATA_ORG_LEAGUE_CODES.ligue_1).toBe("FL1");
    expect(FOOTBALL_DATA_ORG_LEAGUE_CODES.premier_league).toBe("PL");
    expect(FOOTBALL_DATA_ORG_LEAGUE_CODES.la_liga).toBe("PD");
  });
});

describe("currentSeason — Brasileirão Série A (calendar-year)", () => {
  // Desde 2026 a Série A começa em janeiro (28/01/2026, 27/01/2027). A regra antiga
  // só virava em abril: dois meses sem os jogos novos.
  it("2027 já vale na 1ª rodada (27/01) e em todo o 1º trimestre", () => {
    for (const day of ["2027-01-27", "2027-02-28", "2027-03-31"]) {
      expect(
        currentSeason("brasileirao_a", new Date(`${day}T22:00:00Z`)),
        day,
      ).toBe(2027);
    }
  });

  it("vira em 1º de janeiro, antes da estreia, pra tabela entrar no sync", () => {
    expect(
      currentSeason("brasileirao_a", new Date("2026-12-31T23:59:59Z")),
    ).toBe(2026);
    expect(
      currentSeason("brasileirao_a", new Date("2027-01-01T00:00:00Z")),
    ).toBe(2027);
  });

  it("última rodada (dezembro) → ano corrente", () => {
    expect(
      currentSeason("brasileirao_a", new Date("2026-12-02T23:00:00Z")),
    ).toBe(2026);
  });
});

describe("seasonForDate — temporada da data do jogo, não de hoje", () => {
  it("jogo de dezembro segue na temporada dele depois da virada", () => {
    expect(seasonForDate("brasileirao_a", "2026-12-02")).toBe(2026);
    expect(seasonForDate("brasileirao_a", "2027-01-27")).toBe(2027);
  });

  it("liga europeia: maio e agosto caem em temporadas diferentes", () => {
    expect(seasonForDate("premier_league", "2027-05-23")).toBe(2026);
    expect(seasonForDate("premier_league", "2027-08-14")).toBe(2027);
  });

  it("eliminatória da Champions em julho já é da temporada nova", () => {
    expect(seasonForDate("champions_league", "2027-07-28")).toBe(2027);
    expect(seasonForDate("champions_league", "2027-05-29")).toBe(2026);
  });
});

describe("currentSeason — Champions League (cross-year)", () => {
  // Champions League runs August (previous year)–May. The label is the year
  // the season STARTED. January–July uses the prior year's label.
  it("January → previous year (season started in August of prior year)", () => {
    expect(
      currentSeason("champions_league", new Date("2026-01-15T12:00:00Z")),
    ).toBe(2025);
  });

  it("July → previous year (final off-season month)", () => {
    expect(
      currentSeason("champions_league", new Date("2026-07-15T12:00:00Z")),
    ).toBe(2025);
  });

  it("August → current year (new season starts)", () => {
    expect(
      currentSeason("champions_league", new Date("2026-08-15T12:00:00Z")),
    ).toBe(2026);
  });

  it("December → current year (mid-season)", () => {
    expect(
      currentSeason("champions_league", new Date("2026-12-01T12:00:00Z")),
    ).toBe(2026);
  });
});

describe("currentSeason — CONMEBOL cups (calendar-year, Feb–Nov)", () => {
  for (const league of ["copa_libertadores", "copa_sudamericana"] as const) {
    it(`${league}: January → previous year (new edition not started)`, () => {
      expect(currentSeason(league, new Date("2027-01-31T23:59:59Z"))).toBe(2026);
    });

    it(`${league}: February → current year (preliminary rounds)`, () => {
      expect(currentSeason(league, new Date("2026-02-01T00:00:00Z"))).toBe(2026);
    });

    it(`${league}: November → current year (final)`, () => {
      expect(currentSeason(league, new Date("2026-11-28T20:00:00Z"))).toBe(2026);
    });
  }
});

describe("currentSeason — World Cup (single edition)", () => {
  // The 2026 tournament is keyed on season 2026 by both providers, regardless
  // of the instant queried.
  it("returns 2026 in June (tournament month)", () => {
    expect(currentSeason("world_cup", new Date("2026-06-11T12:00:00Z"))).toBe(
      2026,
    );
  });

  it("returns 2026 regardless of the date", () => {
    expect(currentSeason("world_cup", new Date("2026-01-01T00:00:00Z"))).toBe(
      2026,
    );
    expect(currentSeason("world_cup", new Date("2026-12-31T23:59:59Z"))).toBe(
      2026,
    );
  });
});

describe("SupportedLeague type", () => {
  it("widens narrow string literals correctly", () => {
    const value: SupportedLeague = "brasileirao_a";
    expect(SUPPORTED_LEAGUES).toContain(value);
  });
});

describe("currentSeason — European domestic leagues (cross-year, like UCL)", () => {
  const leagues: SupportedLeague[] = ["serie_a", "bundesliga", "ligue_1"];

  it("September → current year (2026/27 season)", () => {
    for (const l of leagues) {
      expect(currentSeason(l, new Date("2026-09-24T12:00:00Z"))).toBe(2026);
    }
  });

  it("May → previous year (season ending)", () => {
    for (const l of leagues) {
      expect(currentSeason(l, new Date("2027-05-20T12:00:00Z"))).toBe(2026);
    }
  });
});

describe("currentSeason — Premier League / La Liga (cross-year)", () => {
  it("August → current year (season kicks off)", () => {
    expect(currentSeason("premier_league", new Date("2026-08-22T12:00:00Z"))).toBe(2026);
    expect(currentSeason("la_liga", new Date("2026-08-15T12:00:00Z"))).toBe(2026);
  });

  it("May → previous year (season finishing)", () => {
    expect(currentSeason("premier_league", new Date("2027-05-20T12:00:00Z"))).toBe(2026);
    expect(currentSeason("la_liga", new Date("2027-05-20T12:00:00Z"))).toBe(2026);
  });
});
