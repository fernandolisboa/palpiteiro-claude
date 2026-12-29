import { z } from "zod";

export const SUPPORTED_LEAGUES = [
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
] as const;
export type SupportedLeague = (typeof SUPPORTED_LEAGUES)[number];
export const SupportedLeagueSchema = z.enum(SUPPORTED_LEAGUES);

// Provider-specific league identifiers. Confirmed via each provider's docs:
//   API-Football v3: league IDs 71 (BSA), 2 (UCL), 1 (World Cup), 135 (Serie A),
//   78 (Bundesliga), 61 (Ligue 1), 13 (Copa Libertadores), 11 (Copa Sudamericana).
//   football-data.org v4: codes BSA / CL / WC / SA / BL1 / FL1 (numeric IDs
//   2013 / 2001 / 2000 / 2019 / 2002 / 2015 also accepted) — all in the free tier.
//   The CONMEBOL cups are NOT on football-data.org's free tier (Libertadores is paid
//   "CLI"; Sudamericana isn't offered), so they have no code: API-Football is their
//   only fixtures source (ADR 0045).
//   Premier League / La Liga: API-Football 39 / 140; football-data.org PL / PD
//   (IDs 2021 / 2014), also free tier.
export const API_FOOTBALL_LEAGUE_IDS: Record<SupportedLeague, number> = {
  brasileirao_a: 71,
  champions_league: 2,
  world_cup: 1,
  serie_a: 135,
  bundesliga: 78,
  ligue_1: 61,
  copa_libertadores: 13,
  copa_sudamericana: 11,
  premier_league: 39,
  la_liga: 140,
};

// Ligas cujos ids de time na API-Football podem ser resolvidos em runtime via
// `/teams?league&season` quando o mapa estático (team-ids.ts) não tem o time
// (ADR 0045, emenda de 2026-09-27). Nas copas o elenco de clubes muda a cada fase
// e a key da API-Football só existe no deploy, então o script de ids não serve.
export const RUNTIME_TEAM_ID_LEAGUES: ReadonlySet<SupportedLeague> =
  new Set<SupportedLeague>([
    // Os 36 clubes da Champions mudam todo ano; o mapa estático segue valendo primeiro.
    "champions_league",
    "copa_libertadores",
    "copa_sudamericana",
  ]);

// Partial: a league missing here isn't served by football-data.org (the adapter
// leaves it out of supportedLeagues, so the FallbackProvider never routes it there).
export const FOOTBALL_DATA_ORG_LEAGUE_CODES: Partial<
  Record<SupportedLeague, string>
> = {
  brasileirao_a: "BSA",
  champions_league: "CL",
  world_cup: "WC",
  serie_a: "SA",
  bundesliga: "BL1",
  ligue_1: "FL1",
  premier_league: "PL",
  la_liga: "PD",
};

/**
 * Returns the season label for a league at a given instant. The label matches
 * what each provider expects on its `season` query param.
 *
 * - Brasileirão Série A (calendar-year): the label is the calendar year. Since
 *   2026 the league kicks off in late January (2026-01-28, 2027-01-27) and ends in
 *   early December, so switching on January 1 publishes the new fixtures before
 *   round 1 and never cuts off a game of the old season.
 * - Champions League and the European domestic leagues (Serie A, Bundesliga,
 *   Ligue 1, Premier League, La Liga) are cross-year: August–May. The label is the year the season
 *   starts. January–July uses the prior year's label.
 * - CONMEBOL cups (Libertadores, Sudamericana): calendar-year, preliminary rounds
 *   from early February to the final in November. January uses the prior year's
 *   label (the new edition hasn't kicked off).
 * - World Cup: single edition. Both providers key the 2026 tournament on
 *   season `2026` (the year it starts). Bump this when the next edition (2030)
 *   is onboarded.
 */
export function currentSeason(
  league: SupportedLeague,
  now: Date = new Date()
): number {
  if (league === "world_cup") {
    return 2026;
  }
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1; // 1-12
  if (league === "brasileirao_a") {
    return year;
  }
  if (league === "copa_libertadores" || league === "copa_sudamericana") {
    return month >= 2 ? year : year - 1;
  }
  // champions_league + European domestic leagues (cross-year)
  return month >= 8 ? year : year - 1;
}

/**
 * Season of a match played on `date` (YYYY-MM-DD, UTC). Lookups of a specific match
 * must use this, not `currentSeason(league)`: API-Football filters by date AND
 * season, so asking for a December game with January's season returns nothing and
 * the match never settles (nor yields the last lineup).
 */
export function seasonForDate(league: SupportedLeague, date: string): number {
  const day = new Date(`${date}T12:00:00Z`);
  // A Champions qualifier played in July already belongs to the new season, although
  // `currentSeason` only switches in August.
  if (league === "champions_league" && day.getUTCMonth() === 6) {
    return day.getUTCFullYear();
  }
  return currentSeason(league, day);
}
