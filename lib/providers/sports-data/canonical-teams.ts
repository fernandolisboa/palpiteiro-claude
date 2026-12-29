import type { SupportedLeague } from "@/lib/providers/sports-data/leagues";

/**
 * Canonical team names per league. `brasileirao_a` is cumulative: relegated clubs
 * stay, because their names key past matches, predictions and rating history.
 * On each promotion/relegation, add the new clubs here, in both `team-ids.ts`, in
 * `lib/view/team-labels.ts` and in `lib/providers/news/team-sources.ts`. Each league is bootstrapped from the
 * provider that first populated it (run the primary provider first so new
 * leagues are seeded from it — ADR-0005). Re-run
 * `scripts/generate-team-ids.ts` to verify coverage and reconcile
 * spelling differences.
 *
 * Each adapter maintains its own `team-ids.ts` mapping these canonical
 * names to the provider-native team IDs. canonical-teams.test.ts asserts
 * both adapter maps cover 100% of this list (where the provider serves it).
 */
export const CANONICAL_TEAMS: Record<SupportedLeague, readonly string[]> = {
  brasileirao_a: [
    "Botafogo FR",
    "CA Mineiro",
    "CA Paranaense",
    "CR Flamengo",
    "CR Vasco da Gama",
    "Chapecoense AF",
    "Clube do Remo",
    "Coritiba FBC",
    "Cruzeiro EC",
    "EC Bahia",
    "EC Juventude",
    "EC Vitória",
    "Fluminense FC",
    "Fortaleza EC",
    "Grêmio FBPA",
    "Mirassol FC",
    // Sem o prefixo Grêmio de propósito: teamsMatch casa por inclusão e confundiria o
    // clube com o Grêmio FBPA (ver normalizeTeamName).
    "Novorizontino",
    "RB Bragantino",
    "SC Corinthians Paulista",
    "SC Internacional",
    "SE Palmeiras",
    "Santos FC",
    "São Paulo FC",
    "Vila Nova FC",
  ] as const,
  // Também cumulativa. Clube fora da lista passa com o nome do provider da vez: os ids
  // vêm da temporada em runtime e o sync reconhece o mesmo jogo com outra grafia
  // (lib/sync/rescheduled-fixtures.ts), então ela não precisa cobrir os 36 do ano.
  champions_league: [
    "AFC Ajax",
    "AS Monaco FC",
    "Arsenal FC",
    "Atalanta BC",
    "Aston Villa FC",
    "Athletic Club",
    "Bayer 04 Leverkusen",
    "Borussia Dortmund",
    "Chelsea FC",
    "Club Atlético de Madrid",
    "Club Brugge KV",
    "Eintracht Frankfurt",
    "FC Barcelona",
    "FC Bayern München",
    "FC Internazionale Milano",
    "FC København",
    "FK Bodø/Glimt",
    "FK Kairat",
    "Galatasaray SK",
    "Juventus FC",
    "Liverpool FC",
    "Manchester City FC",
    "Manchester United FC",
    "Newcastle United FC",
    "Olympique de Marseille",
    "PAE Olympiakos SFP",
    "PSV",
    "Paphos FC",
    "Paris Saint-Germain FC",
    "Qarabağ Ağdam FK",
    "Real Betis Balompié",
    "Real Madrid CF",
    "Royale Union Saint-Gilloise",
    "SK Slavia Praha",
    "SSC Napoli",
    "Sport Lisboa e Benfica",
    "Sporting Clube de Portugal",
    "Tottenham Hotspur FC",
    "Villarreal CF",
  ] as const,
  world_cup: [
    "Algeria",
    "Argentina",
    "Australia",
    "Austria",
    "Belgium",
    "Bosnia & Herzegovina",
    "Brazil",
    "Canada",
    "Cape Verde Islands",
    "Colombia",
    "Congo DR",
    "Croatia",
    "Curaçao",
    "Czech Republic",
    "Ecuador",
    "Egypt",
    "England",
    "France",
    "Germany",
    "Ghana",
    "Haiti",
    "Iran",
    "Iraq",
    "Ivory Coast",
    "Japan",
    "Jordan",
    "Mexico",
    "Morocco",
    "Netherlands",
    "New Zealand",
    "Norway",
    "Panama",
    "Paraguay",
    "Portugal",
    "Qatar",
    "Saudi Arabia",
    "Scotland",
    "Senegal",
    "South Africa",
    "South Korea",
    "Spain",
    "Sweden",
    "Switzerland",
    "Tunisia",
    "Türkiye",
    "USA",
    "Uruguay",
    "Uzbekistan",
  ] as const,
  // Bootstrap vazio: scripts/generate-team-ids.ts semeia estas listas a partir do
  // provider primário antes de a liga ser ligada no /admin/leagues (ADR 0050; o
  // toggle recusa liga com lista vazia).
  serie_a: [],
  bundesliga: [],
  ligue_1: [],
  // Copas (ADR 0045, emenda 2026-09-27): os ids vêm da API-Football em runtime
  // (RUNTIME_TEAM_ID_LEAGUES); esta lista só fixa a grafia dos clubes vivos no
  // mata-mata pra casar com a The Odds API ("Palmeiras-SP", "Flamengo-RJ",
  // "Estudiantes La Plata"). Por isso os brasileiros usam o nome curto da
  // API-Football, não o do Brasileirão ("SE Palmeiras" não casa "Palmeiras-SP").
  // Clube fora da lista passa direto com o nome da API-Football.
  copa_libertadores: [
    "Estudiantes de La Plata",
    "Flamengo",
    "Fluminense",
    "Palmeiras",
  ],
  // Final 2026 (21/11): grafia conferida em
  // /v4/sports/soccer_conmebol_copa_sudamericana/events ("Clube Atlético Mineiro").
  copa_sudamericana: ["Atlético Mineiro", "Boca Juniors"],
  premier_league: [
    "AFC Bournemouth",
    "Arsenal FC",
    "Aston Villa FC",
    "Brentford FC",
    "Brighton & Hove Albion FC",
    "Chelsea FC",
    "Coventry City FC",
    "Crystal Palace FC",
    "Everton FC",
    "Fulham FC",
    "Hull City AFC",
    "Ipswich Town FC",
    "Leeds United FC",
    "Liverpool FC",
    "Manchester City FC",
    "Manchester United FC",
    "Newcastle United FC",
    "Nottingham Forest FC",
    "Sunderland AFC",
    "Tottenham Hotspur FC",
  ] as const,
  la_liga: [
    "Athletic Club",
    "CA Osasuna",
    "Club Atlético de Madrid",
    "Deportivo Alavés",
    "Elche CF",
    "FC Barcelona",
    "Getafe CF",
    "Levante UD",
    "Málaga CF",
    "RC Celta de Vigo",
    "RC Deportivo La Coruña",
    "RCD Espanyol",
    "Racing Santander",
    "Rayo Vallecano",
    "Real Betis Balompié",
    "Real Madrid CF",
    "Real Sociedad de Fútbol",
    "Sevilla FC",
    "Valencia CF",
    "Villarreal CF",
  ] as const,
};

export function isCanonicalTeam(
  name: string,
  league: SupportedLeague
): boolean {
  return CANONICAL_TEAMS[league].includes(name);
}
