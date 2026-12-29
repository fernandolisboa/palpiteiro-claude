import { DataEmptyLine } from "@/components/data-empty-line";
import { MatchCollapsible } from "@/components/match-collapsible";
import { Separator } from "@/components/ui/separator";
import { getSportsDataProvider } from "@/lib/providers/sports-data";
import type {
  FixtureRef,
  NormalizedInjury,
  NormalizedLineup,
} from "@/lib/providers/sports-data/types";
import { plural } from "@/lib/text/plural";
import { loadSection } from "@/lib/view/section-load";
import { toInjuriesView, toLineupView } from "@/lib/view/sections";

type Props = {
  fixtureRef: FixtureRef;
};

function logAuxError(kind: string, err: unknown) {
  console.error(
    JSON.stringify({
      scope: "match-sections-auxiliary",
      kind,
      error: "fetch_failed",
      message: err instanceof Error ? err.message : String(err),
    }),
  );
}

export async function MatchAuxiliarySections({ fixtureRef }: Props) {
  const provider = getSportsDataProvider();
  const [injuriesResult, lineup] = await Promise.all([
    loadSection<{ home: NormalizedInjury[]; away: NormalizedInjury[] }>(
      () => provider.getInjuriesByFixture(fixtureRef),
      { home: [], away: [] },
      (err) => logAuxError("injuries", err),
    ),
    loadSection<NormalizedLineup | undefined>(
      () => provider.getLineups(fixtureRef),
      undefined,
      (err) => logAuxError("lineups", err),
    ),
  ]);

  const injuriesView = toInjuriesView({
    available: injuriesResult.reason === null,
    home: injuriesResult.data.home,
    away: injuriesResult.data.away,
  });
  const lineupView = toLineupView(lineup.data, {
    homeTeam: fixtureRef.homeTeam,
    awayTeam: fixtureRef.awayTeam,
  });

  const injuriesCount = injuriesView.home.length + injuriesView.away.length;

  // Bloco sem dado vira uma linha (#576); com dado, o MatchCollapsible (fechado).
  return (
    <>
      <div className="pt-3">
        {injuriesView.available && injuriesCount > 0 ? (
          <MatchCollapsible title="Lesões e suspensões" meta={plural(injuriesCount, "baixa")}>
            <InjuriesBody view={injuriesView} />
          </MatchCollapsible>
        ) : (
          <DataEmptyLine
            title="Lesões e suspensões"
            reason={injuriesResult.reason ?? "nenhuma baixa reportada"}
          />
        )}
      </div>
      <div className="pt-3">
        {lineupView.available ? (
          <MatchCollapsible
            title="Escalações"
            meta={lineupView.home && lineupView.away ? "divulgadas" : "parciais"}
          >
            <LineupBody view={lineupView} />
          </MatchCollapsible>
        ) : (
          <DataEmptyLine
            title="Escalações"
            reason={lineup.reason ?? "ainda não divulgadas"}
          />
        )}
      </div>
    </>
  );
}

function InjuriesBody({
  view,
}: {
  view: ReturnType<typeof toInjuriesView>;
}) {
  return (
    <div className="flex max-w-reading flex-col gap-3">
      {(["home", "away"] as const).map((side) => {
        const items = view[side];
        if (items.length === 0) return null;
        return (
          <div key={side} className="flex flex-col gap-1">
            <span className="text-meta uppercase tracking-label text-muted-foreground">
              {side === "home" ? "mandante" : "visitante"}
            </span>
            {items.map((p) => (
              <div
                key={`${side}-${p.name}`}
                className="flex items-center justify-between text-body-sm tracking-tight"
              >
                <span className="text-foreground">{p.name}</span>
                <span className="text-meta text-muted-foreground">
                  {p.status}
                </span>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function LineupBody({
  view,
}: {
  view: ReturnType<typeof toLineupView>;
}) {
  if (!view.available) return null;
  return (
    <div className="flex flex-col gap-3">
      {(["home", "away"] as const).map((side, i) => {
        const lineup = view[side];
        if (!lineup) return null;
        return (
          <div key={side} className="flex flex-col gap-1.5">
            {i > 0 && <Separator />}
            <div className="flex items-center justify-between pt-1">
              <span className="text-meta uppercase tracking-label text-muted-foreground">
                {side === "home" ? "mandante" : "visitante"}
              </span>
              {lineup.formation && (
                <span className="font-mono text-meta tabular-nums text-muted-foreground">
                  {lineup.formation}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-body-sm tracking-tight">
              {lineup.starters.map((p) => (
                <span key={p}>{p}</span>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
