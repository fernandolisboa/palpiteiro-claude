import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { IntentLink } from "@/components/intent-link";

import { AdminSubTabs } from "@/components/admin/admin-sub-tabs";
import { PageHeading } from "@/components/admin/page-heading";
import { ScrollTable } from "@/components/admin/scroll-table";
import { EmptyState } from "@/components/empty-state";
import {
  ANALYSIS_ENGINES,
  ANALYSIS_ENGINE_LABEL,
} from "@/lib/ai/engine/analysis-engine";
import {
  deriveCalibration,
  deriveCalibrationByEngine,
  deriveCalibrationByMarket,
  filterByEngineSegment,
  filterByMarket,
  parseEngineSegment,
  type CalibrationGroup,
  type EngineCalibration,
  type EngineSegment,
  type MarketCalibration,
  withoutRechecks,
} from "@/lib/calibration/derive";
import {
  CALIBRATED_MARKET_LABEL,
  POSITIVE_SELECTION,
  parseMarketSegment,
  type CalibratedMarketKey,
} from "@/lib/calibration/markets";
import type { ReliabilityBin } from "@/lib/calibration/metrics";
import { loadKellyGate } from "@/lib/calibration/kelly-live";
import type { KellyGate } from "@/lib/calibration/phase-c-gate";
import {
  deriveConfidenceCalibration,
  type ConfidenceEraSummary,
} from "@/lib/calibration/palpite-confidence";
import { PALPITE_CONFIDENCE_BANDS } from "@/lib/ai/palpites/confidence";
import { getMarketCalibrationRows } from "@/lib/db/queries/calibration";
import { getPalpiteConfidenceRows } from "@/lib/db/queries/palpite-confidence";
import { plural } from "@/lib/text/plural";
import { RevisitRefresh } from "@/components/revisit-refresh";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Calibração" };

// Gateado por app/(app)/admin/layout.tsx (role === "admin" → notFound pra outros).
// Harness de calibração (Report 03 rec. 3, ADR 0037): mede o P(seleção) do modelo
// contra os resultados liquidados, com o mercado no-vig de benchmark. Substituto vivo
// dos backtests desescopados. Recortes na URL:
//  - `?market=` (#453): over/under (default), 1X2, ambos marcam, dupla chance. A
//    tabela "por mercado" compara todos; o resto da página é do mercado escolhido.
//  - `?engine=llm|code_jev` (ADR 0041 §5/§7, #513): recorta resumo/versões/bins; a
//    tabela "por motor" compara os dois lado a lado (no mercado escolhido).
// O gate do Kelly NÃO é recortado — é o mesmo número (over/under, todos os motores)
// que o predict lê pra decidir o staking.

const BACKTEST_REPORT_URL =
  "https://github.com/fernandolisboa/palpiteiro-claude/blob/main/docs/reports/10-backtest-dixon-coles.md";

const fmt3 = (n: number) => (Number.isFinite(n) ? n.toFixed(3) : "—");
const fmtSkill = (n: number) =>
  Number.isFinite(n) ? `${n >= 0 ? "+" : ""}${n.toFixed(3)}` : "—";
const fmtPct = (n: number | null) =>
  n === null ? "—" : `${(n * 100).toFixed(0)}%`;

type PageProps = {
  searchParams: Promise<{
    engine?: string | string[];
    market?: string | string[];
  }>;
};

// Motor e calibração · calibração (#633; antes /admin/calibration).
const CALIBRATION_PATH = "/admin/motor/calibracao";

// Link do recorte, omitindo os defaults (over/under, todos os motores).
function calibrationHref(market: CalibratedMarketKey, engine: EngineSegment) {
  const params = new URLSearchParams();
  if (market !== "over_under") params.set("market", market);
  if (engine !== "all") params.set("engine", engine);
  const qs = params.toString();
  return qs ? `${CALIBRATION_PATH}?${qs}` : CALIBRATION_PATH;
}

// Rótulo da faixa de probabilidade dos bins: no binário é o lado positivo; no N-ário
// os bins misturam as seleções (um-contra-o-resto).
const BIN_LABEL: Record<CalibratedMarketKey, string> = {
  over_under: "faixa P(over)",
  btts: "faixa P(sim)",
  match_result: "faixa P(seleção)",
  double_chance: "faixa P(seleção)",
};

export default async function AdminCalibrationPage({ searchParams }: PageProps) {
  // Role checado na própria página, não só no layout: o App Router pode renderizar o
  // segmento da página sem re-rodar o layout (auditoria de segurança 2026-11-01).
  if ((await getSession())?.user?.role !== "admin") notFound();
  const params = await searchParams;
  const segment = parseEngineSegment(params.engine);
  const market = parseMarketSegment(params.market);
  const [rows, gate, confidence] = await Promise.all([
    getMarketCalibrationRows(),
    loadKellyGate(),
    getPalpiteConfidenceRows(),
  ]);
  const byMarket = deriveCalibrationByMarket(
    filterByEngineSegment(rows, segment),
  );
  const marketRows = filterByMarket(rows, market);
  const byEngine = deriveCalibrationByEngine(marketRows);
  const scoped = filterByEngineSegment(marketRows, segment);
  const { overall, byVersion } = deriveCalibration(scoped);
  // Mesmo universo do resumo: sem as reconferências com a escalação (#619).
  const betCount = withoutRechecks(scoped).filter((r) => r.isBet).length;
  const segmentLabel =
    segment === "all" ? "todos os motores" : ANALYSIS_ENGINE_LABEL[segment];
  const marketLabel = CALIBRATED_MARKET_LABEL[market];
  const isNary = POSITIVE_SELECTION[market] === null;

  return (
    <div className="bg-background text-foreground">
      <RevisitRefresh />
      <div className="mx-auto w-full max-w-reading px-6 py-8">
        <PageHeading
          title="Motor e calibração"
          subtitle="calibração · P(seleção) do modelo vs resultados · benchmark = mercado no-vig"
        />
        <AdminSubTabs section="/admin/motor" current={CALIBRATION_PATH} />

        <GateSection gate={gate} />

        <BacktestSection />

        <ConfidenceSection
          eras={deriveConfidenceCalibration(confidence.rows)}
          skipped={confidence.skipped}
        />

        {rows.length > 0 && (
          <MarketSection
            markets={byMarket}
            market={market}
            segment={segment}
            segmentLabel={segmentLabel}
          />
        )}

        {rows.length > 0 && (
          <EngineSection
            engines={byEngine.engines}
            unattributed={byEngine.unattributed}
            market={market}
            segment={segment}
          />
        )}

        {marketRows.length === 0 ? (
          <EmptyState
            title={`Sem predições de ${marketLabel} liquidadas ainda`}
            description={`O harness enche conforme as análises de ${marketLabel} são liquidadas (com a probabilidade do modelo persistida). Volte depois de alguns jogos.`}
          />
        ) : overall === null ? (
          <EmptyState
            title={`Sem predições de ${marketLabel} liquidadas do motor ${segmentLabel} ainda`}
            description={`O recorte enche conforme as análises de ${marketLabel} desse motor são liquidadas. Os outros motores seguem na tabela acima.`}
          />
        ) : (
          <>
            {/* Resumo agregado (do recorte) */}
            <section className="pb-8">
              <h2 className="pb-3 font-mono text-meta uppercase tracking-label text-muted-foreground">
                resumo · {marketLabel} · {segmentLabel} · {plural(overall.n, "predição", "predições")}
                · {plural(betCount, "aposta")} · {plural(overall.n - betCount, "passe")}
              </h2>
              <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-3">
                <Kpi label="log-loss modelo" value={fmt3(overall.model.logLoss)} />
                <Kpi
                  label="log-loss mercado"
                  value={fmt3(overall.market.logLoss)}
                />
                <Kpi label="brier modelo" value={fmt3(overall.model.brier)} />
                <Kpi label="brier mercado" value={fmt3(overall.market.brier)} />
                <Kpi
                  label="slope modelo"
                  value={fmt3(overall.model.slope)}
                  hint="1 = calibrado · <1 = overconfident"
                />
                <Kpi
                  label="skill (log-loss)"
                  value={fmtSkill(overall.logLossSkill)}
                  hint={
                    overall.logLossSkill >= 0
                      ? "modelo bate o mercado"
                      : "mercado bate o modelo"
                  }
                />
              </div>
            </section>

            {/* Por versão de prompt */}
            <section className="pb-8">
              <h2 className="pb-3 font-mono text-meta uppercase tracking-label text-muted-foreground">
                por versão · {marketLabel} · {segmentLabel}
              </h2>
              <p className="pb-3 text-meta leading-relaxed text-muted-foreground tracking-tight">
                LLM: versão do prompt do cartucho. Código + JEV: fonte de λ, versão dos
                julgamentos e dos pesos (o narrador não mexe no número). As
                reconferências com a escalação (recheck=…) só aparecem aqui: dividem o
                resultado com a análise original e ficam fora do resumo e das outras
                tabelas.
              </p>
              <ScrollTable label="Por versão">
                <table className="w-full text-body-sm tabular-nums">
                  <thead>
                    <tr className="border-b border-border text-left font-mono text-meta uppercase tracking-label text-muted-foreground">
                      <Th>versão</Th>
                      <Th align="right">n</Th>
                      <Th align="right">LL modelo</Th>
                      <Th align="right">LL mercado</Th>
                      <Th align="right">Brier mod.</Th>
                      <Th align="right">Brier merc.</Th>
                      <Th align="right">slope</Th>
                      <Th align="right">skill LL</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {byVersion.map((g) => (
                      <VersionRow key={g.version} g={g} />
                    ))}
                  </tbody>
                </table>
              </ScrollTable>
            </section>

            {/* Confiabilidade agregada (10 bins) */}
            <section className="pb-8">
              <h2 className="pb-3 font-mono text-meta uppercase tracking-label text-muted-foreground">
                confiabilidade do modelo · {marketLabel} · {segmentLabel} · 10
                bins
              </h2>
              <p className="pb-3 text-meta leading-relaxed text-muted-foreground tracking-tight">
                Bem calibrado ⇒ previsto ≈ observado em cada faixa. Faixas vazias omitidas.
                {isNary &&
                  ` Em ${marketLabel} cada seleção entra como um evento sim/não (um-contra-o-resto), então a faixa mistura as seleções e o n conta pares, não predições.`}
              </p>
              <ScrollTable label="Confiabilidade do modelo">
                <table className="w-full text-body-sm tabular-nums">
                  <thead>
                    <tr className="border-b border-border text-left font-mono text-meta uppercase tracking-label text-muted-foreground">
                      <Th>{BIN_LABEL[market]}</Th>
                      <Th align="right">n</Th>
                      <Th align="right">previsto</Th>
                      <Th align="right">observado</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {overall.model.bins
                      .filter((b) => b.n > 0)
                      .map((b) => (
                        <BinRow key={b.lo} b={b} />
                      ))}
                  </tbody>
                </table>
              </ScrollTable>
            </section>
          </>
        )}
      </div>
    </div>
  );
}

// Gates da Fase C (ADR 0039). O Dixon-Coles é julgado por backtest offline; aqui só
// o Kelly, que depende do dado ao vivo. "pronto" não liga nada: é o sinal pra abrir
// o build do Kelly. As bandas do ADR 0019 seguem até lá.
function GateSection({ gate }: { gate: KellyGate }) {
  return (
    <section id="gate-do-kelly" className="scroll-mt-20 pb-8">
      <h2 className="pb-3 font-mono text-meta uppercase tracking-label text-muted-foreground">
        gate do kelly · {gate.ready ? "pronto" : "ainda não"}
      </h2>
      <ScrollTable label="Gate do Kelly">
        <table className="w-full text-body-sm tabular-nums">
          <tbody>
            {gate.checks.map((c) => (
              <tr key={c.key} className="border-b border-border last:border-b-0">
                <Td>{c.label}</Td>
                <Td align="right">{c.detail}</Td>
                <Td align="right">
                  <span
                    className={
                      c.pass ? "text-foreground" : "text-muted-foreground"
                    }
                  >
                    {c.pass ? "ok" : "falta"}
                  </span>
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollTable>
      <p className="pt-2 text-meta leading-relaxed text-muted-foreground tracking-tight">
        CLV = Δ no-vig contra a linha de fechamento (+ = bateu o mercado). Skill =
        log-loss do mercado − do modelo por análise de over/under, passes incluídos.
        Todos os motores juntos, sem recorte: é o mesmo gate que o predict lê pra
        ligar o quarter-Kelly. O Dixon-Coles é validado por backtest (ADR 0039),
        não por este gate.
      </p>
    </section>
  );
}

// Backtest offline da Fase C (ADR 0039, report 10): Dixon-Coles vs λ heurístico. O
// backtest do §7 do ADR 0041 (code+JEV vs estatístico puro / LLM) ainda não rodou.
// Estático: o report é um snapshot versionado; a manchete só muda com um run novo.
function BacktestSection() {
  return (
    <section className="pb-8">
      <h2 className="pb-3 font-mono text-meta uppercase tracking-label text-muted-foreground">
        backtest offline · fase c
      </h2>
      <p className="text-meta leading-relaxed text-muted-foreground tracking-tight">
        Dixon-Coles vs λ heurístico, 987 jogos do Brasileirão 2023–25 em
        walk-forward: log-loss −0.011 em over 2.5 (IC 90% abaixo de 0 → GO) e
        −0.042 em 1X2; no 1X2 o fechamento ainda bate o DC por ~0.02. No over 2.5
        nenhum modelo bate a taxa-base: o heurístico fica pior (+0.013) e o DC só
        empata. Por isso o code_jev usa o Dixon-Coles desde o ADR 0051 e cai no
        heurístico quando falta ajuste recente da liga, quando um dos times tem
        pouco histórico ou com a flag desligada. O backtest code+JEV do ADR 0041
        §7 ainda não rodou.{" "}
        <a
          href={BACKTEST_REPORT_URL}
          target="_blank"
          rel="noreferrer"
          className="text-foreground underline underline-offset-2 hover:text-muted-foreground"
        >
          report 10
        </a>
      </p>
    </section>
  );
}

const CONFIDENCE_WORD = { baixa: "baixa", media: "média", alta: "alta" } as const;
const ERA_LABEL = {
  modelo: "palpite pelo modelo (#668)",
  motor: "pelo motor",
  llm: "LLM (antes do #649)",
} as const;

// Confiança do palpite (#649, ADR 0069): a P que o motor deu ao resultado do placar
// provável, por faixa, contra o resultado de 90 minutos. A era LLM fica de comparação.
function ConfidenceSection({
  eras,
  skipped,
}: {
  eras: ConfidenceEraSummary[];
  skipped: number;
}) {
  const { media, alta } = PALPITE_CONFIDENCE_BANDS;
  const motorWithout = eras.find((e) => e.era === "motor")?.withoutConfidence ?? 0;
  return (
    <section className="pb-8">
      <h2 className="pb-3 font-mono text-meta uppercase tracking-label text-muted-foreground">
        confiança do palpite · resultado do placar provável
      </h2>
      <ScrollTable label="Confiança do palpite">
        <table className="w-full text-body-sm tabular-nums">
          <thead>
            <tr className="border-b border-border text-left font-mono text-meta uppercase tracking-label text-muted-foreground">
              <Th>fonte</Th>
              <Th>faixa</Th>
              <Th align="right">n</Th>
              <Th align="right">jogos</Th>
              <Th align="right">previsto</Th>
              <Th align="right">acerto</Th>
            </tr>
          </thead>
          <tbody>
            {eras.flatMap((e) =>
              e.bands.map((b) => (
                <tr
                  key={`${e.era}-${b.level}`}
                  className="border-b border-border last:border-b-0"
                >
                  <Td>{ERA_LABEL[e.era]}</Td>
                  <Td>{CONFIDENCE_WORD[b.level]}</Td>
                  <Td align="right">{b.n}</Td>
                  <Td align="right">{b.matches}</Td>
                  <Td align="right">{fmtPct(b.meanForecast)}</Td>
                  <Td align="right">{fmtPct(b.hitRate)}</Td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </ScrollTable>
      <p className="pt-2 text-meta leading-relaxed text-muted-foreground tracking-tight">
        Desde o #649 a confiança é a chance que o modelo dá ao resultado (casa, empate ou
        fora) do placar provável: abaixo de {media}% é baixa, de {media}% a menos de{" "}
        {alta}% é média, a partir de {alta}% é alta. Previsto = essa chance, em média; acerto = quantas
        vezes o resultado bateu com o placar de 90 minutos. Só palpites de pré-jogo
        liquidados, o mais novo de cada jogo e usuário.
        {motorWithout > 0 &&
          ` ${plural(motorWithout, "palpite pelo motor ficou", "palpites pelo motor ficaram")} sem confiança (sem a chance do modelo pro jogo).`}
        {skipped > 0 &&
          ` ${plural(skipped, "palpite liquidado ficou", "palpites liquidados ficaram")} fora por não ter o placar de 90 minutos gravado (override manual) ou dado ilegível.`}
      </p>
    </section>
  );
}

// Comparação ao vivo dos motores (ADR 0041 §5, #513) + o seletor de recorte. Sempre
// as duas linhas: o motor sem amostra mostra "—" em vez de sumir da comparação.
function EngineSection({
  engines,
  unattributed,
  market,
  segment,
}: {
  engines: EngineCalibration[];
  unattributed: number;
  market: CalibratedMarketKey;
  segment: EngineSegment;
}) {
  return (
    <section className="pb-8">
      <h2 className="pb-3 font-mono text-meta uppercase tracking-label text-muted-foreground">
        por motor · {CALIBRATED_MARKET_LABEL[market]}
      </h2>
      <ScrollTable label="Por motor">
        <table className="w-full text-body-sm tabular-nums">
          <thead>
            <tr className="border-b border-border text-left font-mono text-meta uppercase tracking-label text-muted-foreground">
              <Th>motor</Th>
              <Th align="right">n</Th>
              <Th align="right">apostas</Th>
              <Th align="right">LL modelo</Th>
              <Th align="right">LL mercado</Th>
              <Th align="right">Brier mod.</Th>
              <Th align="right">slope</Th>
              <Th align="right">skill LL</Th>
            </tr>
          </thead>
          <tbody>
            {engines.map((e) => (
              <EngineRow key={e.engine} e={e} />
            ))}
          </tbody>
        </table>
      </ScrollTable>
      <nav
        aria-label="Recorte por motor"
        className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-3 font-mono text-meta uppercase tracking-label"
      >
        <span className="text-muted-foreground">recorte:</span>
        <SegmentLink
          href={calibrationHref(market, "all")}
          label="todos"
          active={segment === "all"}
        />
        {ANALYSIS_ENGINES.map((engine) => (
          <SegmentLink
            key={engine}
            href={calibrationHref(market, engine)}
            label={ANALYSIS_ENGINE_LABEL[engine]}
            active={segment === engine}
          />
        ))}
      </nav>
      {unattributed > 0 && (
        <p className="pt-2 text-meta leading-relaxed text-muted-foreground tracking-tight">
          {unattributed} predição(ões) com motor desconhecido no modelVersion:
          entram em todos, fora dos recortes.
        </p>
      )}
    </section>
  );
}

// Comparação entre mercados (#453), no recorte de motor atual. Sempre os quatro: o
// mercado sem amostra mostra "—". O nome do mercado é o seletor do resto da página.
function MarketSection({
  markets,
  market,
  segment,
  segmentLabel,
}: {
  markets: MarketCalibration[];
  market: CalibratedMarketKey;
  segment: EngineSegment;
  segmentLabel: string;
}) {
  return (
    <section className="pb-8">
      <h2 className="pb-3 font-mono text-meta uppercase tracking-label text-muted-foreground">
        por mercado · {segmentLabel}
      </h2>
      <ScrollTable label="Por mercado">
        <table className="w-full text-body-sm tabular-nums">
          <thead>
            <tr className="border-b border-border text-left font-mono text-meta uppercase tracking-label text-muted-foreground">
              <Th>mercado</Th>
              <Th align="right">n</Th>
              <Th align="right">apostas</Th>
              <Th align="right">LL modelo</Th>
              <Th align="right">LL mercado</Th>
              <Th align="right">Brier mod.</Th>
              <Th align="right">slope</Th>
              <Th align="right">skill LL</Th>
            </tr>
          </thead>
          <tbody>
            {markets.map((m) => (
              <MarketRow
                key={m.market}
                m={m}
                href={calibrationHref(m.market, segment)}
                active={m.market === market}
              />
            ))}
          </tbody>
        </table>
      </ScrollTable>
      <p className="pt-2 text-meta leading-relaxed text-muted-foreground tracking-tight">
        n = predições liquidadas, passes incluídos. Over/under e ambos marcam
        medem o lado positivo (over, sim); 1X2 e dupla chance medem cada seleção
        como um evento sim/não. No 1X2 o log-loss é o multiclasse (−ln p do
        resultado), o mesmo do report 10. Clique no mercado pra abrir o detalhe
        abaixo.
      </p>
    </section>
  );
}

function MarketRow({
  m,
  href,
  active,
}: {
  m: MarketCalibration;
  href: string;
  active: boolean;
}) {
  const g = m.group;
  return (
    <tr className="border-b border-border last:border-b-0">
      <Td>
        <SegmentLink
          href={href}
          label={CALIBRATED_MARKET_LABEL[m.market]}
          active={active}
        />
      </Td>
      <Td align="right">{g?.n ?? 0}</Td>
      <Td align="right">{m.bets}</Td>
      <SummaryCells g={g} />
    </tr>
  );
}

function SegmentLink({
  href,
  label,
  active,
}: {
  href: string;
  label: string;
  active: boolean;
}) {
  return (
    <IntentLink
      href={href}
      aria-current={active ? "page" : undefined}
      className={
        active
          ? "text-foreground underline underline-offset-4"
          : "text-muted-foreground hover:text-foreground"
      }
    >
      {label}
    </IntentLink>
  );
}

function EngineRow({ e }: { e: EngineCalibration }) {
  const g = e.group;
  return (
    <tr className="border-b border-border last:border-b-0">
      <Td>{ANALYSIS_ENGINE_LABEL[e.engine]}</Td>
      <Td align="right">{g?.n ?? 0}</Td>
      <Td align="right">{e.bets}</Td>
      <SummaryCells g={g} />
    </tr>
  );
}

// As 5 colunas de métrica das tabelas "por mercado" e "por motor"; "—" sem amostra.
function SummaryCells({ g }: { g: CalibrationGroup | null }) {
  return (
    <>
      <Td align="right">{g ? fmt3(g.model.logLoss) : "—"}</Td>
      <Td align="right">{g ? fmt3(g.market.logLoss) : "—"}</Td>
      <Td align="right">{g ? fmt3(g.model.brier) : "—"}</Td>
      <Td align="right">{g ? fmt3(g.model.slope) : "—"}</Td>
      <Td align="right">
        {g ? (
          <span
            className={
              g.logLossSkill >= 0 ? "text-foreground" : "text-muted-foreground"
            }
          >
            {fmtSkill(g.logLossSkill)}
          </span>
        ) : (
          "—"
        )}
      </Td>
    </>
  );
}

function Kpi({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="flex flex-col gap-1 bg-background px-4 py-3">
      <span className="font-mono text-meta uppercase tracking-label text-muted-foreground">
        {label}
      </span>
      <span className="text-body font-medium tabular-nums">{value}</span>
      {hint && (
        <span className="font-mono text-meta text-muted-foreground">{hint}</span>
      )}
    </div>
  );
}

function Th({
  children,
  align = "left",
}: {
  children: React.ReactNode;
  align?: "left" | "right";
}) {
  return (
    <th
      className={`px-3 py-2 font-normal ${align === "right" ? "text-right" : ""}`}
    >
      {children}
    </th>
  );
}

function Td({
  children,
  align = "left",
}: {
  children: React.ReactNode;
  align?: "left" | "right";
}) {
  return (
    <td className={`px-3 py-2 ${align === "right" ? "text-right" : ""}`}>
      {children}
    </td>
  );
}

function VersionRow({ g }: { g: CalibrationGroup }) {
  return (
    <tr className="border-b border-border last:border-b-0">
      <Td>
        <span className="font-mono text-meta">{g.version}</span>
      </Td>
      <Td align="right">{g.n}</Td>
      <Td align="right">{fmt3(g.model.logLoss)}</Td>
      <Td align="right">{fmt3(g.market.logLoss)}</Td>
      <Td align="right">{fmt3(g.model.brier)}</Td>
      <Td align="right">{fmt3(g.market.brier)}</Td>
      <Td align="right">{fmt3(g.model.slope)}</Td>
      <Td align="right">
        <span
          className={
            g.logLossSkill >= 0 ? "text-foreground" : "text-muted-foreground"
          }
        >
          {fmtSkill(g.logLossSkill)}
        </span>
      </Td>
    </tr>
  );
}

function BinRow({ b }: { b: ReliabilityBin }) {
  return (
    <tr className="border-b border-border last:border-b-0">
      <Td>
        <span className="font-mono text-meta">
          {`${(b.lo * 100).toFixed(0)}–${(b.hi * 100).toFixed(0)}%`}
        </span>
      </Td>
      <Td align="right">{b.n}</Td>
      <Td align="right">{fmtPct(b.meanForecast)}</Td>
      <Td align="right">{fmtPct(b.meanOutcome)}</Td>
    </tr>
  );
}
