import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { ResultBadge } from "@/components/result-badge";
import { LEAGUE_LABEL } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { PredictionDetailView, SignTone } from "@/lib/view/dashboard";

function Row({
  label,
  value,
  className,
}: {
  label: string;
  value: string;
  className?: string;
}) {
  return (
    <div className="flex items-center justify-between border-b border-border-subtle py-2">
      <span className="text-meta uppercase tracking-label text-muted-foreground">
        {label}
      </span>
      <span className={cn("text-body tabular-nums", className)}>{value}</span>
    </div>
  );
}

// Zero (anulada, devolvida, sem aposta) não é ganho: fica neutro.
const PROFIT_CLASS: Record<SignTone, string> = {
  positive: "text-edge-fg",
  negative: "text-destructive",
  zero: "text-muted-foreground",
};

function SectionLabel({ children }: { children: string }) {
  return (
    <h2 className="pb-2 pt-7 text-meta uppercase tracking-label text-muted-foreground">
      {children}
    </h2>
  );
}

function RawPayload({ label, json }: { label: string; json: string }) {
  return (
    <details className="rounded-lg border border-border bg-surface-2">
      <summary className="cursor-pointer select-none rounded-md px-4 py-2.5 text-meta uppercase tracking-label text-muted-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        {label}
      </summary>
      <pre className="max-h-[420px] overflow-auto border-t border-border px-4 py-3 font-mono text-meta leading-relaxed">
        {json}
      </pre>
    </details>
  );
}

export function PredictionDetail({
  view,
  backHref = "/dashboard",
  backLabel = "dashboard",
}: {
  view: PredictionDetailView;
  backHref?: string;
  backLabel?: string;
}) {
  const { match, prediction, clv, outcome, aiCall, rawPayloads } = view;
  // CLV sinalizado: + (bateu o fechamento) = verde, − = vermelho, "—" = neutro.
  const clvTone = (value: string) =>
    value.startsWith("+")
      ? "text-edge-fg"
      : value.startsWith("-")
        ? "text-destructive"
        : "text-muted-foreground";

  return (
    <PageContainer width="reading">
      <PageHeader
        back={{ href: backHref, label: backLabel }}
        title={`${match.home} × ${match.away}`}
        meta={`${LEAGUE_LABEL[match.league]} · ${match.kickoff}`}
        className="pb-2 lg:pb-2"
      />

      <SectionLabel>predição</SectionLabel>
      <Row label="mercado" value={prediction.market} />
      <Row label="recomendação" value={prediction.rec} />
      <Row label="confiança" value={prediction.confidence} />
      <Row label="vantagem" value={prediction.edge ?? "—"} />
      <Row label="prob. implícita" value={prediction.implied} />
      <Row label="odd de entrada" value={prediction.odd} />
      <Row label="odd mínima" value={prediction.minOdd} />
      <Row label="stake" value={prediction.stake} />
      <Row label="gerada em" value={prediction.createdAt} />

      <SectionLabel>CLV (linha de fechamento)</SectionLabel>
      {clv.available ? (
        <>
          <Row label="odd de fechamento" value={clv.closingOdd} />
          <Row
            label="CLV razão de odds"
            value={clv.oddsRatioPct}
            className={clvTone(clv.oddsRatioPct)}
          />
          <Row
            label="CLV no-vig"
            value={clv.noVigDeltaPp}
            className={clvTone(clv.noVigDeltaPp)}
          />
        </>
      ) : (
        <p className="text-body text-muted-foreground">
          Sem closing line capturada — o CLV (seu preço vs o de fechamento)
          aparece quando a odd de fechamento for capturada perto do kickoff.
        </p>
      )}

      <SectionLabel>racional</SectionLabel>
      <p className="text-body leading-relaxed tracking-tight">
        {prediction.rationale}
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5 pt-3 text-body-sm text-muted-foreground">
        {prediction.factors.map((f, i) => (
          <li key={i}>{f}</li>
        ))}
      </ul>

      <SectionLabel>resultado</SectionLabel>
      {outcome ? (
        <>
          <div className="flex items-center justify-between border-b border-border-subtle py-2">
            <span className="text-meta uppercase tracking-label text-muted-foreground">
              resultado
            </span>
            {view.isPass ? (
              <span className="text-body text-muted-foreground">Sem aposta</span>
            ) : (
              <ResultBadge result={outcome.result} />
            )}
          </div>
          {outcome.voidNote && !view.isPass && (
            <p className="border-b border-border-subtle py-2 text-body-sm tracking-tight text-muted-foreground">
              {outcome.voidNote}
            </p>
          )}
          <Row
            label="lucro"
            value={view.isPass ? "—" : outcome.profit}
            className={PROFIT_CLASS[outcome.profitTone]}
          />
          <Row label="placar do jogo" value={match.score} />
          <Row
            label={outcome.settlementMetric.label}
            value={outcome.settlementMetric.value}
          />
          <Row label="liquidada em" value={outcome.settledAt} />
          <Row
            label="override manual"
            value={outcome.manual ? "sim" : "não"}
          />
        </>
      ) : (
        <p className="text-body text-muted-foreground">
          Em aberto: o resultado aparece depois que o jogo for apurado.
        </p>
      )}

      {aiCall && (
        <>
          <SectionLabel>chamada de IA</SectionLabel>
          <Row label="modelo" value={aiCall.model} />
          <Row label="prompt" value={aiCall.promptVersion} />
          <Row
            label="tokens"
            value={`${aiCall.inputTokens} in${
              aiCall.cacheReadInputTokens > 0
                ? ` (${aiCall.cacheReadInputTokens} do cache)`
                : ""
            } · ${aiCall.outputTokens} out`}
          />
          <Row label="custo" value={aiCall.costUsd} />
          <Row label="latência" value={`${aiCall.latencyMs}ms`} />
          <Row label="status" value={aiCall.status} />
          {rawPayloads?.errorMessage ? (
            <Row
              label="erro"
              value={rawPayloads.errorMessage}
              className="ml-4 min-w-0 text-right text-body-sm [overflow-wrap:anywhere]"
            />
          ) : null}
        </>
      )}

      {rawPayloads ? (
        <>
          <SectionLabel>payloads brutos</SectionLabel>
          <div className="flex flex-col gap-2">
            <RawPayload label="input (prompt enviado)" json={rawPayloads.input} />
            <RawPayload label="output (resposta crua)" json={rawPayloads.output} />
          </div>
        </>
      ) : (
        aiCall && (
          <>
            <SectionLabel>payloads brutos</SectionLabel>
            <p className="text-body-sm text-muted-foreground">
              Disponíveis só para admin (protegem o prompt do sistema).
            </p>
          </>
        )
      )}
    </PageContainer>
  );
}
