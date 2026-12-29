"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { Loader2, RefreshCw, RotateCcw, Sparkles } from "lucide-react";

import {
  consumeRun,
  getRun,
  startRun,
  subscribeRun,
  type RunEntry,
} from "@/components/palpites/palpite-run-store";
import type { ProgressStepView } from "@/components/palpites/palpite-progress";
import {
  toHeroRunOutcome,
  type HeroRunOutcome,
} from "@/lib/ai/progress/protocol";
import { serverReachable } from "@/lib/client/server-reachable";
import { markRouterCacheStale } from "@/lib/nav/router-cache";
import { useOptionalRouter } from "@/lib/nav/use-optional-router";
import { cn } from "@/lib/utils";
import { analysisCostPhrase } from "@/lib/view/analysis-cost";

// "Analisar com IA" direto da lista de jogos. Dispara o MESMO run da página do jogo
// (rota de streaming → runPalpiteHero, com os mesmos gates e a mesma cobrança) e guarda
// o run no mesmo store por jogo (palpite-run-store): abrir o jogo no meio mostra as
// etapas de agora, e o HERO entrega o desfecho lá também.

/** O `title` do botão: o que faz, quanto usa do limite (#701) e que demora. */
export function rowAnalyzeTitle(again: boolean, units: number | undefined): string {
  return `${again ? "Analisar de novo com IA" : "Analisar com IA"}: ${analysisCostPhrase(units)} e leva alguns minutos.`;
}

export type RowAnalysis =
  | { kind: "idle" }
  | { kind: "running"; step: string | null; steps: ProgressStepView[] }
  | { kind: "done" }
  // palpiteId = o palpite que valia quando o run começou: outro palpite na linha (refeito
  // no jogo, outra aba) aposenta o aviso. Ausente = vale enquanto o run estiver no store.
  | { kind: "error"; message: string; palpiteId?: string | null };

// As análises podem sair sem o palpite novo (a síntese falhou). O palpite da linha é o de
// antes: a linha mostra o aviso em vez de "analisado" com ele.
function rowOutcome(outcome: HeroRunOutcome, palpiteId: string | null): RowAnalysis {
  if (!outcome.ok) return { kind: "error", message: outcome.error, palpiteId };
  if (outcome.palpiteError !== undefined) {
    return { kind: "error", message: outcome.palpiteError, palpiteId };
  }
  return { kind: "done" };
}

// O fim de cada run relê a lista uma vez só, mesmo com as duas árvores (celular e
// desktop) montadas e olhando o mesmo jogo.
const refreshed = new WeakSet<RunEntry>();

// Estado da linha fora do store de runs, compartilhado pelas duas árvores: "analisado"
// depois de a lista entregar o run (o refresh ainda não trouxe o `hasPrediction`) e o
// run pela reserva da server action, que não passa pelo store.
const rowStates = new Map<string, RowAnalysis>();
const rowListeners = new Map<string, Set<() => void>>();

function setRowState(matchId: string, state: RowAnalysis | null) {
  if (state) rowStates.set(matchId, state);
  else rowStates.delete(matchId);
  for (const l of rowListeners.get(matchId) ?? []) l();
}

function subscribeRowState(matchId: string, listener: () => void): () => void {
  let set = rowListeners.get(matchId);
  if (!set) {
    set = new Set();
    rowListeners.set(matchId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) rowListeners.delete(matchId);
  };
}

// Testes: cada caso começa sem estado de linha de outro.
export function resetRowStatesForTests(): void {
  rowStates.clear();
  rowListeners.clear();
}

function currentStep(entry: RunEntry): string | null {
  for (let i = entry.steps.length - 1; i >= 0; i--) {
    if (entry.steps[i].status === "active") return entry.steps[i].label;
  }
  return null;
}

// Só um run de pré-jogo completo é "da linha". Um "só o palpite" ou um run ao vivo que
// terminou com a lista aberta fica pro HERO entregar na página do jogo.
function isRowRun(entry: RunEntry): boolean {
  return entry.fromList === true || (entry.intent === "analysis" && !entry.live);
}

const FALLBACK_ERROR = "Falha temporária ao gerar análise. Tente novamente.";

/**
 * Estado do run deste jogo pra linha da lista. O run vive no store por jogo (o mesmo do
 * HERO); a lista entrega o run que terminou bem (relê a lista e tira do store, pra o
 * HERO não reabrir as etapas de um run já visto) e deixa as falhas no store, que o HERO
 * também mostra. `canAnalyze` falso esconde a falha: sem botão, sem "tentar de novo".
 */
export function useRowAnalysis(
  matchId: string,
  canAnalyze: boolean,
  // O palpite exibido na linha (null = nenhum).
  palpiteId: string | null,
): {
  state: RowAnalysis;
  start: () => void;
} {
  const router = useOptionalRouter();
  const subscribe = useCallback(
    (listener: () => void) => subscribeRun(matchId, listener),
    [matchId],
  );
  const entry = useSyncExternalStore(subscribe, () => getRun(matchId), () => null);
  const subscribeRow = useCallback(
    (listener: () => void) => subscribeRowState(matchId, listener),
    [matchId],
  );
  const rowState = useSyncExternalStore(
    subscribeRow,
    () => rowStates.get(matchId) ?? null,
    () => null,
  );

  const finished = entry?.status === "finished" ? entry : null;
  useEffect(() => {
    if (!finished || refreshed.has(finished)) return;
    refreshed.add(finished);
    // O jogo guardado no cache do roteador também fica velho (#639).
    markRouterCacheStale();
    if (!isRowRun(finished)) return;
    if (finished.outcome && !finished.outcome.ok) return;
    // Terminou bem (ou sem desfecho conhecido): a lista relida decide pelo
    // `hasPrediction`; "analisado" só quando o run disse que deu certo.
    // O palpite de partida vem do run, não desta linha: a do /time não sabe o dela.
    if (finished.outcome) {
      setRowState(matchId, rowOutcome(finished.outcome, finished.baseSetId));
    }
    // Sem o palpite novo, o registro fica no store: o HERO também avisa no jogo.
    if (!finished.outcome?.palpiteError) consumeRun(matchId);
    if (!finished.refresh) return;
    if (finished.outcome?.ok) {
      router?.refresh();
      return;
    }
    // Sem o desfecho, o acompanhamento desistiu, e pode ter sido por falta de rede.
    void serverReachable().then((reachable) => {
      if (reachable) router?.refresh();
    });
  }, [finished, matchId, router]);

  const start = useCallback(() => {
    const formData = new FormData();
    formData.set("matchId", matchId);
    formData.set("intent", "analysis");
    formData.set("pageLive", "0");
    setRowState(matchId, null);
    void startRun(matchId, formData, {
      intent: "analysis",
      live: false,
      baseSetId: palpiteId,
      fromList: true,
    }).then(async (mode) => {
      if (mode !== "fallback") return;
      setRowState(matchId, { kind: "running", step: null, steps: [] });
      // Import sob demanda: a reserva quase nunca roda, e a lista (e os testes que a
      // renderizam soltos) não carrega o módulo das actions à toa.
      const result = await import("@/app/actions/predictions")
        .then(({ runPalpiteHero }) => runPalpiteHero(null, formData))
        .catch(() => null);
      const outcome: HeroRunOutcome = result
        ? toHeroRunOutcome(result)
        : { ok: false, error: FALLBACK_ERROR };
      // A action já revalida /jogos; o cache do roteador guarda o jogo velho.
      markRouterCacheStale();
      setRowState(matchId, rowOutcome(outcome, palpiteId));
    });
  }, [matchId, palpiteId]);

  const state = ((): RowAnalysis => {
    if (entry?.status === "running") {
      return { kind: "running", step: currentStep(entry), steps: entry.steps };
    }
    // Linha sem palpite não mostra nada velho como novo: o aviso fica.
    const outdated =
      rowState?.kind === "error" && palpiteId !== null && rowState.palpiteId !== palpiteId;
    if (rowState && !outdated) return rowState;
    if (finished && isRowRun(finished) && finished.outcome && !finished.outcome.ok) {
      return { kind: "error", message: finished.outcome.error };
    }
    return { kind: "idle" };
  })();
  if (state.kind === "error" && !canAnalyze) return { state: { kind: "idle" }, start };
  return { state, start };
}

const CHIP =
  "relative z-10 inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2.5 text-meta font-medium whitespace-nowrap";

export const ROW_FOCUS =
  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

// Some na linha destacada pelo passo "abra um jogo" do tour (guided-tour.tsx).
export const ROW_TOUR_HIDDEN =
  "[[data-tour-interactive]_[data-tour=match-row]_&]:hidden";

/** "analisado": já analisado, ou o run da linha acabou de dar certo. */
export function showsAnalyzed(
  state: RowAnalysis,
  hasPrediction: boolean
): boolean {
  return hasPrediction || state.kind === "done";
}

// Começam pela palavra do botão: quem usa comando de voz fala o que lê.
const ANALYZE_LABEL = "Analisar com IA";
const REANALYZE_LABEL = "Reanalisar com IA";
const RETRY_LABEL = "Tentar de novo a análise com IA";
const PROGRESS_LABEL = "Ver o progresso da análise";

/**
 * A ação da linha: "analisar", "reanalisar" quando o jogo já tem análise, "analisando"
 * durante o run e "tentar de novo" se falhou. Em repouso todas são cinza quietas (a
 * lista tem muitas); o que muda é o ícone: a faísca quente pra analisar, o ↻ cinza pra
 * reanalisar. No hover/foco, quente (analisar) ou azul do "analisado" (reanalisar).
 * `relative z-10`: fica acima do link esticado da linha.
 *
 * look: chip (pílula com a palavra), icon (só o ícone, no lugar da setinha), block
 * (largura toda do pai, embaixo das odds).
 */
export function RowAnalyzeChip({
  state,
  onStart,
  onShowProgress,
  match,
  hasPrediction,
  canAnalyze,
  analysisUnits,
  look = "chip",
  className,
}: {
  state: RowAnalysis;
  onStart: () => void;
  // Durante o run, tocar em "analisando" abre as etapas (celular). Ausente = só o selo.
  onShowProgress?: () => void;
  // "Flamengo x Palmeiras": diz de qual jogo é o botão pra quem anda de botão em botão.
  match: string;
  hasPrediction: boolean;
  canAnalyze: boolean;
  // Quantas análises do limite do dia o toque usa (MatchListRowView).
  analysisUnits?: number;
  look?: "chip" | "icon" | "block";
  className?: string;
}) {
  const icon = look === "icon";
  const shape = icon
    ? "relative z-10 inline-flex size-8 shrink-0 items-center justify-center rounded-md border"
    : look === "block"
      ? "relative z-10 inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-md border px-2.5 text-meta font-medium whitespace-nowrap"
      : CHIP;
  const glyph = icon ? "size-3.5" : "size-3";
  if (state.kind === "running") {
    const running = cn(
      shape,
      "border-palpite-border bg-palpite-soft text-palpite-strong-fg",
      className
    );
    const body = (
      <>
        <Loader2
          aria-hidden="true"
          className={cn("palpite-spin animate-spin", glyph)}
        />
        {!icon && "analisando"}
      </>
    );
    if (onShowProgress) {
      return (
        <button
          type="button"
          onClick={onShowProgress}
          data-focus-fallback=""
          aria-label={`Analisando, ver o progresso: ${match}`}
          title={PROGRESS_LABEL}
          className={cn(running, "cursor-pointer", ROW_FOCUS)}
        >
          {body}
        </button>
      );
    }
    return (
      <span
        role={icon ? "img" : undefined}
        aria-label={icon ? "analisando" : undefined}
        title={icon ? "Analisando" : undefined}
        className={running}
      >
        {body}
      </span>
    );
  }
  if (!canAnalyze) return null;
  const retry = state.kind === "error";
  const again = !retry && showsAnalyzed(state, hasPrediction);
  const label = retry ? RETRY_LABEL : again ? REANALYZE_LABEL : ANALYZE_LABEL;
  return (
    <button
      type="button"
      onClick={onStart}
      title={rowAnalyzeTitle(again, analysisUnits)}
      data-focus-fallback=""
      aria-label={`${label}: ${match}`}
      className={cn(
        shape,
        ROW_TOUR_HIDDEN,
        "border-border bg-background text-muted-foreground cursor-pointer transition-colors",
        ROW_FOCUS,
        again
          ? "hover:border-accent-border hover:bg-accent-soft hover:text-accent-fg"
          : "hover:border-palpite-border hover:bg-palpite-soft hover:text-palpite-strong-fg",
        className
      )}
    >
      {retry ? (
        <RotateCcw aria-hidden="true" className={glyph} />
      ) : again ? (
        <RefreshCw aria-hidden="true" className={glyph} />
      ) : (
        <Sparkles
          aria-hidden="true"
          className={cn("text-palpite-strong-fg", icon ? "size-4" : "size-3")}
        />
      )}
      {!icon && (retry ? "tentar de novo" : again ? "reanalisar" : "analisar")}
    </button>
  );
}

/** "Flamengo x Palmeiras": o jogo da linha no nome dos botões e na região viva. */
export function rowMatchLabel(m: { home: { name: string }; away: { name: string } }): string {
  return `${m.home.name} x ${m.away.name}`;
}

/**
 * Região viva da linha, sempre montada (a que nasce junto com o texto não é anunciada): a
 * etapa de agora, o erro ou o fim. O texto visível fica fora dela.
 */
export function RowAnalyzeLive({ state, match }: { state: RowAnalysis; match: string }) {
  return (
    <p role="status" className="sr-only">
      {state.kind === "running"
        ? (state.step ?? "Começando a análise")
        : state.kind === "error"
          ? state.message
          : state.kind === "done"
            ? `Análise pronta: ${match}`
            : null}
    </p>
  );
}

/**
 * A linha de baixo durante e depois do run (celular): a etapa de agora ("Lendo os
 * preços do mercado") ou o erro. O leitor de tela ouve pela RowAnalyzeLive.
 */
export function RowAnalyzeStatus({
  state,
  className,
}: {
  state: RowAnalysis;
  className?: string;
}) {
  if (state.kind !== "running" && state.kind !== "error") return null;
  const text =
    state.kind === "running" ? (state.step ?? "Começando a análise") : state.message;
  return (
    <p
      className={cn(
        // Acima do link esticado da linha: o `title` da etapa cortada aparece.
        "relative z-10 text-meta tracking-tight",
        state.kind === "running" && "truncate",
        state.kind === "error" ? "text-destructive" : "text-muted-foreground",
        className,
      )}
      title={text}
    >
      {text}
    </p>
  );
}
