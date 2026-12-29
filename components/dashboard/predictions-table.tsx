import { IntentLink } from "@/components/intent-link";
import { ChevronRight } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/empty-state";
import { ResultBadge } from "@/components/result-badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { appendBackParam } from "@/lib/view/back-href";
import { LEAGUE_LABEL } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  groupPredictionRows,
  profitTone,
  type PredictionRowView,
  type SignTone,
} from "@/lib/view/dashboard";

// Cor pelo TIPO da recomendação (recKind, derivado do valor cru), nunca pelo rótulo
// de tela. Seleções de outros mercados ("Casa", "Sim", nome do jogador) ficam neutras.
const REC_CLASS: Record<PredictionRowView["recKind"], string> = {
  over: "text-edge-fg",
  under: "text-accent-fg",
  pass: "text-muted-foreground",
  other: "text-foreground",
};

const PROFIT_CLASS: Record<SignTone, string> = {
  positive: "text-edge-fg",
  negative: "text-destructive",
  zero: "text-muted-foreground",
};

export function PredictionsTable({
  rows,
  basePath = "/dashboard",
  listHref,
}: {
  rows: PredictionRowView[];
  basePath?: string;
  // URL filtrada do dashboard (/dashboard?…) → preserva o estado de busca ao abrir
  // uma predição e voltar. Ausente → link de detalhe limpo.
  listHref?: string;
}) {
  if (rows.length === 0) {
    return <EmptyState title="Nenhuma predição com esses filtros." />;
  }

  return (
    <>
      <div className="hidden rounded-xl border border-border bg-card lg:block">
        <Table>
          <TableHeader>
            <TableRow className="border-border hover:bg-transparent">
              {[
                "jogo",
                "liga",
                "data",
                "rec",
                "odd",
                "vantagem",
                "conf",
                "status",
                "lucro",
                "",
              ].map((h, i) => (
                <TableHead
                  key={h || `c${i}`}
                  className={cn(
                    "text-meta uppercase tracking-label text-muted-foreground",
                    ["odd", "vantagem", "conf", "lucro"].includes(h) && "text-right",
                  )}
                >
                  {h || <span className="sr-only">detalhe</span>}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              return (
                <TableRow key={r.id} className="border-border-subtle">
                  <TableCell className="max-w-[220px]">
                    {/* A célula é whitespace-nowrap: sem o truncate no próprio link o
                        nome do jogo vaza por cima do selo da liga (#574 linha 8). */}
                    <IntentLink
                      href={appendBackParam(`${basePath}/${r.id}`, listHref, basePath)}
                      title={r.title}
                      className="block max-w-[220px] truncate rounded-sm font-medium tracking-tight hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                      {r.home} × {r.away}
                    </IntentLink>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      size="xs"
                      className="uppercase tracking-label text-muted-foreground"
                    >
                      {LEAGUE_LABEL[r.league]}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-mono text-meta tabular-nums text-muted-foreground">
                    {r.when}
                  </TableCell>
                  <TableCell>
                    <div
                      className={cn("text-meta font-medium", REC_CLASS[r.recKind])}
                    >
                      {r.rec}
                    </div>
                    <div className="text-meta text-muted-foreground">
                      {r.market}
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-mono text-body-sm tabular-nums">
                    {r.odd}
                  </TableCell>
                  <TableCell className="text-right font-mono text-body-sm tabular-nums text-muted-foreground">
                    {r.edge ?? "—"}
                  </TableCell>
                  <TableCell className="text-right font-mono text-body-sm tabular-nums text-muted-foreground">
                    {r.confidence}
                  </TableCell>
                  <TableCell>
                    {/* Sem aposta não tem resultado: a liquidação grava void, mas "Anulada"
                        leria como aposta cancelada. Traço neutro no lugar do selo. */}
                    {r.recKind === "pass" ? (
                      <span className="text-meta text-muted-foreground">—</span>
                    ) : (
                      <ResultBadge result={r.status} />
                    )}
                  </TableCell>
                  <TableCell
                    className={cn(
                      "text-right font-mono text-body-sm tabular-nums",
                      PROFIT_CLASS[profitTone(r.profitUnits)],
                    )}
                  >
                    {r.profit ?? "—"}
                  </TableCell>
                  <TableCell className="w-8">
                    <IntentLink
                      href={appendBackParam(`${basePath}/${r.id}`, listHref, basePath)}
                      aria-label="Abrir predição"
                      className="rounded-sm text-muted-fg-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                      <ChevronRight className="size-3.5" />
                    </IntentLink>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <PredictionCards rows={rows} basePath={basePath} listHref={listHref} />
    </>
  );
}

// Abaixo de lg a tabela escondia resultado e lucro atrás de rolagem lateral e repetia o
// jogo a cada mercado: um cartão por jogo, com uma linha por mercado.
function PredictionCards({
  rows,
  basePath,
  listHref,
}: {
  rows: PredictionRowView[];
  basePath: string;
  listHref?: string;
}) {
  return (
    <ul className="flex flex-col gap-3 lg:hidden">
      {groupPredictionRows(rows).map(({ matchId, rows: markets, total }) => {
        const match = markets[0];
        return (
          <li key={matchId} className="overflow-hidden rounded-xl border border-border bg-card">
            <div className="flex items-start justify-between gap-3 px-4 pt-3 pb-2.5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="break-words text-body font-medium tracking-tight">
                  {match.home} × {match.away}
                </span>
                <span className="text-meta text-muted-foreground">
                  {LEAGUE_LABEL[match.league]} · {match.when}
                </span>
              </div>
              {total && (
                <span className="flex shrink-0 flex-col items-end gap-0.5">
                  <span
                    className={cn(
                      "font-mono text-body font-medium tabular-nums",
                      PROFIT_CLASS[total.tone],
                    )}
                  >
                    {total.text}
                  </span>
                  <span className="text-meta text-muted-foreground">no jogo</span>
                </span>
              )}
            </div>
            <ul>
              {markets.map((r) => (
                <li key={r.id} className="border-t border-border-subtle">
                  <IntentLink
                    href={appendBackParam(`${basePath}/${r.id}`, listHref, basePath)}
                    className="flex min-h-11 items-center gap-3 px-4 py-2.5 hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50"
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="break-words text-body-sm tracking-tight">
                        <span className="text-muted-foreground">{r.market}: </span>
                        <span className={cn("font-medium", REC_CLASS[r.recKind])}>{r.rec}</span>
                      </span>
                      {/* A confiança fica no detalhe: aqui, só o que cabe numa linha. */}
                      {r.recKind !== "pass" && (
                        <span className="text-meta tabular-nums text-muted-foreground">
                          odd {r.odd}
                          {r.edge !== null && ` · vantagem ${r.edge}`}
                        </span>
                      )}
                    </span>
                    {r.recKind !== "pass" && (
                      <span className="flex shrink-0 flex-col items-end gap-1">
                        <ResultBadge result={r.status} />
                        {r.profit !== null && (
                          <span
                            className={cn(
                              "font-mono text-body-sm tabular-nums",
                              PROFIT_CLASS[profitTone(r.profitUnits)],
                            )}
                          >
                            {r.profit}
                          </span>
                        )}
                      </span>
                    )}
                    <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-fg-2" />
                  </IntentLink>
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ul>
  );
}
