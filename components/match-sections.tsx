import { DataEmptyLine } from "@/components/data-empty-line";
import { FormSection } from "@/components/form-section";
import { H2HSection } from "@/components/h2h-section";
import { MatchCollapsible } from "@/components/match-collapsible";
import { StandingsSection } from "@/components/standings-section";
import { LEAGUE_LABEL } from "@/lib/format";
import { getSportsDataProvider } from "@/lib/providers/sports-data";
import type {
  FixtureRef,
  NormalizedFixture,
  NormalizedH2H,
  NormalizedStanding,
} from "@/lib/providers/sports-data/types";
import { plural } from "@/lib/text/plural";
import { loadSection } from "@/lib/view/section-load";
import {
  toFormView,
  toH2HView,
  toStandingsView,
  withDisplayTeamNames,
} from "@/lib/view/sections";
import type { LeagueKey } from "@/lib/view/types";

const FORM_LAST = 5;
const H2H_LAST = 5;

type Props = {
  fixtureRef: FixtureRef;
  leagueKey: LeagueKey;
};

function logSectionError(err: unknown) {
  console.error(
    JSON.stringify({
      scope: "match-sections",
      error: "section_fetch_failed",
      message: err instanceof Error ? err.message : String(err),
    }),
  );
}

export async function MatchSections({ fixtureRef, leagueKey }: Props) {
  const provider = getSportsDataProvider();

  // Promise.all em 4 fetches; cada um isolado em catch pra que falha parcial
  // (ex.: time ausente no map de IDs) degrade a seção, não derrube a boundary.
  const [homeForm, awayForm, h2h, standing] = await Promise.all([
    loadSection<NormalizedFixture[]>(
      () => provider.getTeamForm(fixtureRef.homeTeam, fixtureRef.league, FORM_LAST),
      [],
      logSectionError,
    ),
    loadSection<NormalizedFixture[]>(
      () => provider.getTeamForm(fixtureRef.awayTeam, fixtureRef.league, FORM_LAST),
      [],
      logSectionError,
    ),
    loadSection<NormalizedH2H[]>(
      () =>
        provider.getH2H(
          fixtureRef.homeTeam,
          fixtureRef.awayTeam,
          fixtureRef.league,
          H2H_LAST,
        ),
      [],
      logSectionError,
    ),
    loadSection<NormalizedStanding | undefined>(
      () => provider.getStandings(fixtureRef.league),
      undefined,
      logSectionError,
    ),
  ]);

  // Nome curto só na borda da tela; as views seguem canônicas (#578).
  const { form: formView, h2h: h2hView } = withDisplayTeamNames(
    toFormView({
      homeTeam: fixtureRef.homeTeam,
      awayTeam: fixtureRef.awayTeam,
      homeForm: homeForm.data,
      awayForm: awayForm.data,
      limit: FORM_LAST,
    }),
    toH2HView(h2h.data, H2H_LAST),
    leagueKey,
  );
  const standingsView = toStandingsView({
    standing: standing.data,
    homeTeam: fixtureRef.homeTeam,
    awayTeam: fixtureRef.awayTeam,
  });

  // Bloco sem dado vira uma linha (#576); com dado, o MatchCollapsible de sempre.
  const hasForm = formView.home.results.length > 0 || formView.away.results.length > 0;
  const standingsTitle = `Classificação · ${LEAGUE_LABEL[leagueKey]}`;

  return (
    <>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {hasForm ? (
          <MatchCollapsible title="Partidas recentes" meta="últimos 5" defaultOpen>
            <FormSection
              view={formView}
              failed={{ home: homeForm.reason, away: awayForm.reason }}
            />
          </MatchCollapsible>
        ) : (
          <DataEmptyLine
            title="Partidas recentes"
            reason={homeForm.reason ?? awayForm.reason ?? "sem jogos recentes"}
          />
        )}
        {h2hView.rows.length > 0 ? (
          <MatchCollapsible
            title="Confrontos diretos (H2H)"
            meta={plural(h2hView.rows.length, "jogo")}
            defaultOpen
          >
            <H2HSection view={h2hView} />
          </MatchCollapsible>
        ) : (
          <DataEmptyLine
            title="Confrontos diretos (H2H)"
            reason={h2h.reason ?? "nenhum confronto recente"}
          />
        )}
      </div>
      <div className="pt-3">
        {standingsView.rows.length > 0 ? (
          <MatchCollapsible title={standingsTitle} meta={standingsView.round} defaultOpen>
            <StandingsSection view={standingsView} />
          </MatchCollapsible>
        ) : (
          <DataEmptyLine title={standingsTitle} reason={standing.reason ?? "classificação indisponível"} />
        )}
      </div>
    </>
  );
}
