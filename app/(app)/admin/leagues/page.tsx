import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { AlertTriangle } from "lucide-react";

import { DefinitionRow } from "@/components/admin/definition-row";
import { PageHeading } from "@/components/admin/page-heading";
import { Callout } from "@/components/ui/callout";
import {
  estimateMonthlyOddsCredits,
  ODDS_API_MONTHLY_CREDITS,
  ODDS_CREDITS_PER_MONTH_ESTIMATE,
  projectRemainingMonthOddsCredits,
} from "@/lib/config/odds-credits";
import { leagueAnchorId } from "@/lib/admin/settings-index";
import { getLeagueSettings } from "@/lib/db/queries/league-settings";
import {
  getProviderQuota,
  type ProviderQuotaRow,
} from "@/lib/db/queries/provider-quota";
import { LEAGUE_LABEL, formatRelativeAgo, leagueToKey } from "@/lib/format";
import { ODDS_API_PROVIDER } from "@/lib/odds/persist-odds-api-quota";
import { CANONICAL_TEAMS } from "@/lib/providers/sports-data/canonical-teams";
import {
  RUNTIME_TEAM_ID_LEAGUES,
  type SupportedLeague,
} from "@/lib/providers/sports-data/leagues";

import { LeagueToggle } from "./league-toggle";
import { RevisitRefresh } from "@/components/revisit-refresh";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Ligas e odds" };

function teamsLabel(league: SupportedLeague, count: number): string {
  if (RUNTIME_TEAM_ID_LEAGUES.has(league)) {
    return count === 0
      ? "ids via API-Football"
      : `${count} nomes · ids via API-Football`;
  }
  return count === 0 ? "times não semeados" : `${count} times cadastrados`;
}

// Saldo real é telemetria: falha de leitura não pode derrubar a página dos toggles.
async function readOddsApiQuota(): Promise<ProviderQuotaRow | null> {
  try {
    return await getProviderQuota(ODDS_API_PROVIDER);
  } catch (err) {
    console.warn(
      JSON.stringify({
        scope: "admin_leagues",
        warning: "falha ao ler provider_quota",
        message: err instanceof Error ? err.message : String(err),
      })
    );
    return null;
  }
}

// A cota da The Odds API reseta por mês: leitura de mês (UTC) anterior não diz o saldo de hoje.
function isSameUtcMonth(a: Date, b: Date): boolean {
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth()
  );
}

// Gateado por app/admin/layout.tsx (role === "admin" → notFound pra outros).
// Ligas ativas no banco (ADR 0050): o toggle vale sem deploy pra home, sync de
// fixtures e prewarm de odds.
export default async function AdminLeaguesPage() {
  // Role checado na própria página, não só no layout: o App Router pode renderizar o
  // segmento da página sem re-rodar o layout (auditoria de segurança 2026-11-01).
  if ((await getSession())?.user?.role !== "admin") notFound();
  const [settings, quota] = await Promise.all([
    getLeagueSettings(),
    readOddsApiQuota(),
  ]);
  const now = new Date();
  const active = settings.filter((s) => s.active).map((s) => s.league);
  const totalCredits = estimateMonthlyOddsCredits(active);
  const overBudget = totalCredits > ODDS_API_MONTHLY_CREDITS;
  const quotaIsCurrent =
    quota !== null && isSameUtcMonth(quota.observedAt, now);
  const ago = quota ? formatRelativeAgo(quota.observedAt, now) : null;
  const quotaReadAgo = ago === "agora" ? "agora" : `há ${ago}`;
  const projectedRest = projectRemainingMonthOddsCredits(active, now);
  const remainingBelowProjection =
    quotaIsCurrent &&
    quota.monthlyRemaining !== null &&
    quota.monthlyRemaining < projectedRest;

  return (
    <div className="bg-background text-foreground">
      <RevisitRefresh />
      <div className="max-w-reading mx-auto w-full px-6 py-8">
        <PageHeading
          title="Ligas e odds"
          subtitle="ligas ativas · créditos da Odds API · sem deploy"
        />

        <section id="orcamento-odds-api" className="scroll-mt-20 pb-8">
          <h2 className="text-meta tracking-label text-muted-foreground pb-3 font-mono uppercase">
            orçamento da odds api
          </h2>
          <DefinitionRow
            wrapBelow="text"
            label={
              <span className="text-body">
                Estimativa mensal das ligas ativas
              </span>
            }
            value={
              <span
                className={
                  overBudget
                    ? "text-meta text-destructive font-mono tabular-nums"
                    : "text-meta text-muted-foreground font-mono tabular-nums"
                }
              >
                ~{totalCredits} / {ODDS_API_MONTHLY_CREDITS} créditos
              </span>
            }
          />
          {quota ? (
            <DefinitionRow
              wrapBelow="name"
              label={<span className="text-body">Saldo real (odds api)</span>}
              value={
                <span
                  className={
                    remainingBelowProjection
                      ? "text-meta text-destructive font-mono tabular-nums"
                      : "text-meta text-muted-foreground font-mono tabular-nums"
                  }
                >
                  usado {quota.monthlyUsed ?? "?"} / {ODDS_API_MONTHLY_CREDITS}{" "}
                  · restam {quota.monthlyRemaining ?? "?"} · lido {quotaReadAgo}
                </span>
              }
            />
          ) : (
            <p className="text-body-sm text-muted-foreground pt-3">
              O saldo real aparece depois do próximo run do prewarm de odds.
            </p>
          )}
          {quota && !quotaIsCurrent && (
            <p className="text-body-sm text-muted-foreground pt-3">
              Última leitura é de um mês anterior; a cota já resetou. O saldo
              atualiza no próximo run do prewarm.
            </p>
          )}
          {remainingBelowProjection && (
            <Callout
              variant="warn"
              className="mt-4"
              icon={<AlertTriangle aria-hidden="true" className="size-4" />}
              title="Saldo abaixo do gasto projetado"
            >
              <p className="text-body-sm text-muted-foreground">
                Restam {quota.monthlyRemaining} créditos, mas as ligas ativas
                devem gastar ~{projectedRest} até o fim do mês (estimativa
                proporcional aos dias restantes, UTC). Desligue alguma liga pra
                não estourar a cota antes do reset.
              </p>
            </Callout>
          )}
          {overBudget && (
            <Callout
              variant="warn"
              className="mt-4"
              icon={<AlertTriangle aria-hidden="true" className="size-4" />}
              title="Acima da cota grátis"
            >
              <p className="text-body-sm text-muted-foreground">
                A soma estimada passa dos {ODDS_API_MONTHLY_CREDITS}{" "}
                créditos/mês. Estourar a cota derruba as odds de todas as ligas
                até o reset mensal. Compare com o saldo real acima.
              </p>
            </Callout>
          )}
          <p className="text-body-sm text-muted-foreground pt-3">
            Só prewarm (ADRs 0044, 0045, 0049); o uso de página soma ~30–80/mês.
          </p>
        </section>

        <section id="ligas" className="scroll-mt-20">
          <h2 className="text-meta tracking-label text-muted-foreground pb-3 font-mono uppercase">
            ligas suportadas
          </h2>
          <div className="border-border rounded-md border">
            {settings.map((s) => {
              const label = LEAGUE_LABEL[leagueToKey(s.league)];
              return (
                <DefinitionRow
                  key={s.league}
                  id={leagueAnchorId(s.league)}
                  wrapBelow="name"
                  className="scroll-mt-20 px-4 py-3 last:border-b-0"
                  label={
                    <div className="flex flex-col">
                      <span className="text-body font-medium">
                        {label}
                        {s.active ? " · ativa" : ""}
                      </span>
                      <span className="text-meta text-muted-foreground font-mono">
                        ~{ODDS_CREDITS_PER_MONTH_ESTIMATE[s.league]}{" "}
                        créditos/mês ·{" "}
                        {teamsLabel(s.league, CANONICAL_TEAMS[s.league].length)}
                      </span>
                    </div>
                  }
                  value={
                    <LeagueToggle
                      league={s.league}
                      label={label}
                      active={s.active}
                    />
                  }
                />
              );
            })}
          </div>
          <p className="text-body-sm text-muted-foreground pt-3">
            Liga sem times precisa ser semeada com scripts/generate-team-ids.ts
            (e deploy) antes de ser ligada. Nas copas os ids vêm da API-Football
            na hora (dá pra ligar sem lista); a lista só fixa a grafia dos
            clubes ainda vivos.
          </p>
        </section>
      </div>
    </div>
  );
}
