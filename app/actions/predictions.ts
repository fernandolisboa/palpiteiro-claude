"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";

import {
  capabilityBlockedMessage,
  capabilityGateMessage,
} from "./not-analyzable";
import { auth } from "@/auth";
import {
  MAX_ADDITIONAL_FETCHES,
  MAX_FANOUT_MARKETS,
  ANALYSES_UNAVAILABLE_MESSAGE,
  RATE_LIMITED_MARKET_MESSAGE,
  capCandidates,
  groupSlotUnits,
  isCodeJevFanOutMarket,
  runCodeJevFanOut,
  runFanOut,
  type FanOutMarket,
  type FanOutOutcome,
  type SlotGrant,
} from "@/lib/ai/best-bet";
import {
  actionDeadline,
  AnalysisDeadlineError,
  canFitCall,
  DEADLINE_MARKET_MESSAGE,
  SYNTHESIS_RESERVE_MS,
} from "@/lib/ai/deadline";
import { readAnalysisEngine } from "@/lib/ai/engine/analysis-engine-flag";
import {
  beginStep,
  isTrackingProgress,
  noteStep,
  setProgressMarketLabels,
  trackStep,
  withRunProgress,
} from "@/lib/ai/progress/run-progress";
import { STEPS, synthesisStep } from "@/lib/ai/progress/steps";
import { getCartridge } from "@/lib/ai/markets/registry";
import {
  modelChoiceForAudience,
  UTILITY_MODEL_ID,
  modelsForAudience,
  type AIModelId,
} from "@/lib/ai/models";
import {
  generateLivePalpites,
  generatePalpites,
  noteStoredNewsStep,
  resolveMatchNews,
  type GenerateLivePalpiteArgs,
} from "@/lib/ai/palpites";
import { PalpiteError } from "@/lib/ai/palpites/types";
import {
  summarizeAnalysesForSynthesis,
  summarizeSavedAnalysesForSynthesis,
  type MarketAnalysisSummary,
} from "@/lib/ai/palpites/synthesis-input";
import {
  IN_PLAY_MARKETS,
  PredictError,
  predict,
  predictInPlay,
} from "@/lib/ai/predict";
import { resolveInPlaySlipModel } from "@/lib/bets/slip-model";
import { loadActionLiveContext, type ActionLiveContext } from "@/lib/live/action-state";
import type { InPlayState } from "@/lib/live/in-play-state";
import {
  currentLiveReadings,
  LIVE_STALE_PAGE_COPY,
  liveMomentPhrase,
  livePageRefusal,
} from "@/lib/live/readings";
import type { InPlayScoreline } from "@/lib/quant/in-play";
import { isEmailAllowed } from "@/lib/auth/whitelist";
import { startAnalysisContextExtraction } from "@/lib/ai/user-palpite/analysis-context";
import {
  getEnableBestBetFanOut,
  getEnableLiveMode,
  getEnableOverUnderExtraLines,
  getEnableParallelFanOut,
  getEnableUserContext,
} from "@/lib/db/queries/ai-config";
import { extractDbCause } from "@/lib/db/pg-error";
import {
  marketsForAudience,
  marketsForLeague,
} from "@/lib/db/queries/market-catalog";
import { getMatchById } from "@/lib/db/queries/matches";
import {
  getAiCallById,
  getPredictionHistoryForMatch,
} from "@/lib/db/queries/predictions";
import { getUserAccessState } from "@/lib/db/queries/users";
import { ensureOddsSnapshotsFresh } from "@/lib/odds/fetch-and-snapshot";
import { checkAnalysisRateLimit, checkPalpitesRateLimit } from "@/lib/rate-limit";
import { getRequestTimeZone } from "@/lib/server/request-timezone";
import { leagueToKey } from "@/lib/format";
import type { SupportedLeague } from "@/lib/providers/sports-data/leagues";
import type { NewsFetchOutcome } from "@/lib/providers/news/types";
import { toAnalysisView } from "@/lib/view/analysis";
import { teamToTeam } from "@/lib/view/team";
import {
  matchPhase,
  matchUnavailableReason,
  type MatchPhase,
} from "@/lib/view/match-availability";
import { ExactScoreParamsSchema } from "@/lib/ai/palpites/cartridges/cartridge";
import { palpitesLimitMessage } from "@/lib/ai/palpites-limit";
import { RUN_BUSY_MESSAGE, withRunLock } from "@/lib/ai/run-lock";
import { toBestBetView } from "@/lib/view/best-bet";
import {
  toDimensionViews,
  toPalpiteHeadlineView,
  type PalpiteHeadlineView,
} from "@/lib/view/palpites-headline";
import type { AnalysisView, BestBetView } from "@/lib/view/types";
import {
  CONTEXT_NOT_USED_NOTICE,
  CONTEXT_UNAVAILABLE_NOTICE,
  analysisContextNotice,
} from "@/lib/user-palpite/analysis-context";
import {
  MAX_CONTEXT_CHARS,
  MIN_CONTEXT_CHARS,
  normalizeReasonText,
} from "@/lib/user-palpite/types";

const REFUSAL_MESSAGE = "O modelo não conseguiu concluir esta análise.";

// Nome de exibição dos times pros rótulos do 1X2/dupla chance da análise recém-feita
// (#574): sem isso o resultado aparece com "Casa"/"Fora" até recarregar a página.
function displayTeams(match: { homeTeam: string; awayTeam: string; league: SupportedLeague }) {
  const league = leagueToKey(match.league);
  return {
    home: teamToTeam(match.homeTeam, league).name,
    away: teamToTeam(match.awayTeam, league).name,
  };
}

export type AnalyzeMatchResult =
  | { ok: true; view: AnalysisView }
  | { ok: false; error: string };

// Contexto do usuário pra copy que depende dele (#524, review).
type MessageContext = {
  // O usuário tem mais de um modelo disponível → vale sugerir trocar de modelo.
  hasAlternativeModel?: boolean;
};

function messageContextFor(isAdmin: boolean): MessageContext {
  return { hasAlternativeModel: modelsForAudience(isAdmin).length > 1 };
}

// Copy de um run que estourou o prazo (#524, review): single-market, sem o
// "não analisado" dos fan-outs.
const DEADLINE_SINGLE_MESSAGE =
  "A análise demorou mais que o limite. Tente novamente.";

// Leitura ao vivo (#594).
const LIVE_STATE_UNAVAILABLE_MESSAGE =
  "Placar ao vivo indisponível agora. Tente em um minuto.";
const NO_IN_PLAY_MODEL_MESSAGE = "Sem modelo para a leitura ao vivo deste jogo.";
// "Gerar só o palpite" ao vivo (#594, PLAN-580 §8.2): só sobre leituras do MESMO
// momento (placar e expulsões de agora, até 10 min).
const NO_LIVE_READING_MESSAGE =
  'Ainda não há leitura ao vivo deste jogo. Use "Analisar com IA".';
const LIVE_READING_STALE_MESSAGE =
  "O jogo mudou desde a última leitura. Use Analisar com IA.";
// Corrida (#594, PLAN-580 §8.2): o jogo apitou entre o clique e o predict de pré-jogo.
// Com o modo ao vivo ligado, a leitura ao vivo pede a página atualizada (a de pré-jogo
// não a mostra e o servidor recusa o pedido ao vivo vindo dela): a mesma copy.
const LIVE_RACE_MESSAGE = LIVE_STALE_PAGE_COPY;

/**
 * A copy de "jogo em andamento" de uma corrida no pré-jogo vira o convite pra leitura ao
 * vivo quando o modo ao vivo está ligado. A flag só é lida nesse caso (flag desligada =
 * a copy de hoje).
 */
async function withLiveRaceCopy(message: string): Promise<string> {
  const startedCopy = capabilityBlockedMessage("analyze", "started");
  if (message !== startedCopy) return message;
  return (await getEnableLiveMode()) ? LIVE_RACE_MESSAGE : message;
}

function friendlyMessage(err: PredictError, ctx: MessageContext = {}): string {
  // PredictError.context contém detalhes técnicos; aqui mapeamos mensagens
  // conhecidas pra UI sem vazar implementação.
  const msg = err.message.toLowerCase();
  if (msg.includes("match not found")) {
    return "Jogo não encontrado.";
  }
  // Leitura ao vivo (#594): o estado envelheceu ou a fase mudou entre a action e o
  // predictInPlay; sem modelo em jogo, a copy da capacidade.
  if (msg.includes("match is not analyzable live")) {
    return LIVE_STATE_UNAVAILABLE_MESSAGE;
  }
  if (msg.includes("no in-play model")) {
    return NO_IN_PLAY_MODEL_MESSAGE;
  }
  if (msg.includes("match is not analyzable")) {
    // Race: o status pode ter virado live/postponed — OU o jogo apitou e o enum
    // segue stale `scheduled` (#385) — entre o guard da action e o gate de
    // predict(). Usa o `status` + `kickoffMs` anexados ao context (predict.ts) pra
    // escolher a copy certa (em-andamento p/ scheduled-já-apitado, não "encerrado").
    const status =
      typeof err.context.status === "string" ? err.context.status : "";
    const kickoffAt =
      typeof err.context.kickoffMs === "number"
        ? new Date(err.context.kickoffMs)
        : undefined;
    const reason = matchUnavailableReason(status, kickoffAt);
    return reason !== null
      ? capabilityBlockedMessage("analyze", reason)
      : "Este jogo já foi encerrado ou cancelado.";
  }
  if (msg.includes("no matching odds")) {
    return "Sem odds publicadas para este jogo no momento.";
  }
  if (msg.includes("no over/under 2.5 odds")) {
    return "Nenhuma odd de mais/menos de 2,5 gols para este jogo.";
  }
  // Mercado *additional* (btts) sem snapshot fresco = o pre-warm por evento não
  // achou book ofertando o mercado pra este jogo (degradou sem escrever).
  if (msg.includes("sem snapshot fresco")) {
    return "Ainda não há odd publicada para este mercado neste jogo.";
  }
  if (msg.includes("fixture not found in provider")) {
    return "Dados do jogo indisponíveis no provider esportivo.";
  }
  if (msg.includes("standings row missing")) {
    return "Dados de classificação indisponíveis pra esta análise.";
  }
  // Recusa do modelo (#524, `stop_reason: "refusal"`).
  // Copy neutra (não insinua que o usuário pediu algo errado). Repetir com o mesmo
  // modelo tende a dar o mesmo resultado, então sugere outro — só se houver outro.
  if (msg.includes("model refused")) {
    return ctx.hasAlternativeModel
      ? `${REFUSAL_MESSAGE} Tente com outro modelo.`
      : REFUSAL_MESSAGE;
  }
  if (msg.includes("zod validation")) {
    return "A resposta do modelo não passou na validação. Tente novamente.";
  }
  return "Falha temporária ao gerar análise. Tente novamente.";
}

// Id da sessão só pra chave da trava. Falha ou sessão ausente = sem trava: a action
// refaz a leitura e recusa o pedido com a mensagem dela.
async function lockUserId(): Promise<string | null> {
  try {
    return (await auth())?.user?.id ?? null;
  } catch {
    return null;
  }
}

/** "Refazer" de uma seção: um run por vez por pessoa, jogo e mercado (#701). */
export async function analyzeMatch(
  prev: AnalyzeMatchResult | null,
  formData: FormData,
): Promise<AnalyzeMatchResult> {
  const matchId = String(formData.get("matchId") ?? "");
  if (!z.uuid().safeParse(matchId).success) {
    return analyzeMatchUnlocked(prev, formData);
  }
  const rawKey = String(formData.get("marketKey") ?? "");
  const marketKey = /^[a-z_]{1,40}$/.test(rawKey) ? rawKey : "over_under";
  return withRunLock(
    { userId: await lockUserId(), scope: `market:${matchId}:${marketKey}` },
    () => analyzeMatchUnlocked(prev, formData),
    () => ({ ok: false, error: RUN_BUSY_MESSAGE }),
  );
}

async function analyzeMatchUnlocked(
  _prev: AnalyzeMatchResult | null,
  formData: FormData,
): Promise<AnalyzeMatchResult> {
  // Prazo do run (#524): medido do início da action, antes de qualquer I/O.
  const deadlineAt = actionDeadline();
  const matchId = String(formData.get("matchId") ?? "");
  if (!matchId) {
    return { ok: false, error: "matchId ausente" };
  }
  if (!z.uuid().safeParse(matchId).success) {
    return { ok: false, error: "Identificador de jogo inválido." };
  }
  const session = await auth();
  if (!session?.user?.id) {
    return { ok: false, error: "Faça login para analisar." };
  }
  // Guarda load-bearing de custo/abuso (#264, ADR 0023): leitura DIRETA do DB de
  // `allowed` ANTES de qualquer chamada paga ao Anthropic — independente da
  // frescura do JWT (que pode estar stale). `null` = row sumiu (reset +
  // claim-admin com cookie velho): recusa a sessão órfã antes do custo (senão a
  // FK ai_calls_user_id_users_id_fk estoura pós-gasto).
  const access = await getUserAccessState(session.user.id);
  if (!access) {
    return { ok: false, error: "Sua sessão expirou. Faça login novamente." };
  }
  // Compõe com o floor do env ANTES de decidir (ADR 0023 §3/§6, mesma semântica
  // de `isSignInAllowed`): um e-mail no floor do env é
  // permitido MESMO com `allowed=false` no DB. Um read cru de `allowed` trancaria
  // o dono/admin do floor (cuja row pode ser `allowed=false`) do próprio app — o
  // auto-lockout que a §6 promete impossível. Bloqueio só morde quem NÃO está no
  // floor e tem `allowed=false`.
  if (!access.allowed && !isEmailAllowed(session.user.email)) {
    return {
      ok: false,
      error: "Seu acesso está bloqueado. Fale com o administrador.",
    };
  }
  // Override de modelo por análise, gateado por AUDIÊNCIA (ADR 0013) e revalidado
  // aqui (server actions são POST chamáveis fora do layout): usuário comum só
  // pode escolher modelos userSelectable; admin enxerga todos.
  // "default"/inválido/fora-da-audiência → cai no default global (sem erro).
  // Defense-in-depth além de esconder o seletor/limitar a lista na UI.
  const isAdmin = session.user.role === "admin";
  const overrideRaw = String(formData.get("modelOverride") ?? "");
  const modelOverride: AIModelId | undefined =
    modelChoiceForAudience(overrideRaw, isAdmin) ?? undefined;
  // Mercado a analisar, gateado por AUDIÊNCIA (ADR 0017) e re-validado AQUI
  // (server actions são POST chamáveis fora do layout): usuário comum só pode
  // escolher mercados graduados; admin enxerga também os ativos-não-graduados
  // (match_result hoje). Um `marketKey` ausente/inválido/fora-da-audiência cai no
  // default over_under (sem erro) — defesa-em-profundidade além de esconder/limitar
  // o seletor na UI. NUNCA gateado em predict.ts (ADR 0017).
  // O match é carregado AQUI (não só em predict) porque o gate de cobertura de liga
  // (#158) precisa de `match.league` ANTES da coerção do marketKey + da chamada paga.
  // Read barato vs LLM pago. predict() re-valida match/analisabilidade depois.
  const match = await getMatchById(matchId);
  if (!match) {
    return { ok: false, error: "Jogo não encontrado." };
  }
  // Analisabilidade ANTES do pre-warm de odds (#174 code review): um jogo
  // não-`scheduled` (encerrado/cancelado/ao vivo/adiado) faria o pre-warm por
  // evento gastar 1 crédito (additional) só pra o predict lançar depois.
  // Curto-circuita aqui (status já em escopo, read grátis), market-agnóstico —
  // espelha o gate de predict.ts.
  const notAnalyzable = capabilityGateMessage("analyzeMarkets", match);
  if (notAnalyzable) {
    return { ok: false, error: notAnalyzable };
  }
  const marketKeyRaw = String(formData.get("marketKey") ?? "");
  // Audiência ∩ cobertura de liga (#158): um POST forjado com `marketKey=btts` numa
  // liga sem cobertura (ex.: brasileirao) é coercido a over_under ANTES de gastar.
  const allowedMarkets = marketsForLeague(
    await marketsForAudience(isAdmin),
    match.league,
  );
  const marketKey = allowedMarkets.some((m) => m.key === marketKeyRaw)
    ? marketKeyRaw
    : "over_under";
  // Linhas extras de over/under (#175): flag global (ai_config) ∩ cobertura da
  // variante multi-linha pra a liga deste match. getCartridge({extraLines}) devolve a
  // variante onde existir (over_under → v3); `candidateLines` a distingue da base e
  // `coveredLeagues` (data-driven, como btts/dc) restringe às ligas validadas. Liga
  // sem cobertura → extraLines=false → caminho featured 2.5 (graceful). Sem literal
  // de mercado: mercados sem variante caem na base mesmo com a flag ligada.
  const extraLinesEnabled = await getEnableOverUnderExtraLines();
  const variantDescriptor = getCartridge(marketKey, {
    extraLines: extraLinesEnabled,
  }).descriptor;
  const extraLines =
    extraLinesEnabled &&
    variantDescriptor.candidateLines !== undefined &&
    (variantDescriptor.coveredLeagues === undefined ||
      variantDescriptor.coveredLeagues.includes(match.league));
  // Teto diário por usuário (Upstash Ratelimit via Vercel KV): recusa ANTES de
  // qualquer chamada paga ao Anthropic e DEPOIS das checagens grátis (#701): jogo
  // inexistente ou encerrado não gasta a análise do dia. Admin tem limite separado/maior. Sem KV
  // configurado, o fallback é por role — admin fail-open, não-admin fail-closed
  // (ADR 0023) — ver lib/rate-limit.ts.
  const rateLimit = await checkAnalysisRateLimit(
    session.user.id,
    session.user.role,
  );
  if (!rateLimit.ok) {
    // reason:"fail-closed" = KV ausente p/ não-admin, não um teto real atingido:
    // a copy de "limite de 0 análises" seria enganosa. Discriminador explícito
    // (não `limit === 0`) pra um limit:0 legítimo do Upstash nunca a disparar.
    if (rateLimit.reason === "fail-closed") {
      return {
        ok: false,
        error: "Análises temporariamente indisponíveis. Tente mais tarde.",
      };
    }
    return {
      ok: false,
      error: `Você atingiu o limite de ${rateLimit.limit} análises por dia. Tente novamente amanhã.`,
    };
  }
  try {
    // Mercado *additional* (btts/dupla chance OU over_under multi-linha sob flag):
    // pré-aquece a snapshot por evento (lazy, 1 crédito, deduplicado pelo gate de
    // frescor) ANTES do predict, pra o caminho de reuso fresco sempre acertar (predict
    // nunca batcheia additional). O descriptor EFETIVO sai de getCartridge(extraLines)
    // — over_under multi-linha vira additional (alternate_totals). Data-driven por
    // oddsSource, nunca `if (market==='btts')`.
    const effectiveDescriptor = getCartridge(marketKey, {
      extraLines,
    }).descriptor;
    if (effectiveDescriptor.oddsSource === "additional") {
      await ensureOddsSnapshotsFresh(match, {
        markets: [effectiveDescriptor],
      });
    }
    // predict() retorna o carrier N-vias { prediction, marketKey, selections }. O
    // marketKey RESOLVIDO + o candidate set alimentam a view N-vias (1X2 → grade
    // de 3) — síncrono, antes de qualquer re-query.
    const { prediction, marketKey: resolvedMarketKey, selections } =
      await predict({
        matchId,
        userId: session.user.id,
        isAdmin,
        modelOverride,
        marketKey,
        extraLines,
        deadlineAt,
      });
    const aiCall = await getAiCallById(prediction.aiCallId);
    // Fuso do usuário (#1) pro "gerado em" da view fresca retornada ao cliente.
    const timeZone = await getRequestTimeZone();
    revalidatePath(`/match/${matchId}`);
    revalidatePath("/jogos");
    return {
      ok: true,
      view: toAnalysisView(
        {
          recommendation: prediction.recommendation,
          confidencePct: prediction.confidencePct,
          rationale: prediction.rationale,
          keyFactors: prediction.keyFactors,
          minimumOdd: prediction.minimumOdd,
          oddAtRecommendation: prediction.oddAtRecommendation,
          bookmaker: prediction.bookmaker,
          impliedProbPct: prediction.impliedProbPct,
          edgePct: prediction.edgePct,
          modelVersion: prediction.modelVersion,
          promptVersion: prediction.promptVersion,
          createdAt: prediction.createdAt,
          judgments: prediction.judgments,
          // Fiação multi-mercado (#170/#173): marketKey RESOLVIDO por predict()
          // (não o literal 'over_under'); `line` da forma do mercado salva (null em
          // 1X2); stake da row recém-gravada; candidate set N-vias retornado por
          // predict() → grade de 3 colunas em 1X2 (toAnalysisView ramifica).
          marketKey: resolvedMarketKey,
          line: prediction.marketParams?.line ?? null,
          stakeUnits: prediction.stakeUnits,
          selections,
        },
        aiCall ? { costUsd: aiCall.costUsd } : null,
        new Date(),
        timeZone,
        displayTeams(match),
      ),
    };
  } catch (err) {
    if (err instanceof PredictError) {
      console.error(
        JSON.stringify({
          scope: "analyzeMatch",
          matchId,
          error: "predict_failed",
          message: err.message,
          context: err.context,
        }),
      );
      return {
        ok: false,
        error: friendlyMessage(err, messageContextFor(isAdmin)),
      };
    }
    if (err instanceof AnalysisDeadlineError) {
      return { ok: false, error: DEADLINE_SINGLE_MESSAGE };
    }
    const dbCause = extractDbCause(err);
    console.error(
      JSON.stringify({
        scope: "analyzeMatch",
        matchId,
        error: "unexpected",
        message: err instanceof Error ? err.message : String(err),
        pgCode: dbCause.code,
        constraint: dbCause.constraint,
        detail: dbCause.detail,
        table: dbCause.table,
        column: dbCause.column,
      }),
    );
    return {
      ok: false,
      error: "Falha temporária ao gerar análise. Tente novamente.",
    };
  }
}

// ─── Modo "melhor aposta do jogo" (#178) ─────────────────────────────────────

export type AnalyzeBestBetResult =
  | {
      ok: true;
      view: BestBetView;
      palpite: PalpiteHeadlineView | null;
      // Só quando `palpite` é null: por que a manchete não saiu (as análises por
      // mercado saíram). O HERO mostra isso em vez de voltar mudo pro estado vazio.
      palpiteError?: string;
      // Só quando o usuário mandou "Contexto extra" (#565): o que aconteceu com ele.
      contextNotice?: string;
    }
  | { ok: false; error: string };

// Copy da síntese que não saiu (o fan-out pago sobreviveu). O admin vê o motivo técnico.
const SYNTHESIS_DEADLINE_MESSAGE =
  "As análises por mercado ficaram prontas, mas o tempo acabou antes de montar o palpite. Tente de novo pelo botão de gerar só o palpite, que usa as análises já salvas sem refazê-las.";
const SYNTHESIS_FAILED_MESSAGE =
  "As análises por mercado ficaram prontas, mas o palpite não saiu desta vez. Tente de novo pelo botão de gerar só o palpite, que usa as análises já salvas sem refazê-las.";

function synthesisFailureMessage(err: unknown, isAdmin: boolean): string {
  if (err instanceof AnalysisDeadlineError) return SYNTHESIS_DEADLINE_MESSAGE;
  if (!isAdmin) return SYNTHESIS_FAILED_MESSAGE;
  let detail = err instanceof Error ? err.message : String(err);
  // Input da síntese fora do schema: lista caminho + motivo em vez do JSON cru do Zod.
  if (err instanceof z.ZodError) {
    detail = `erro de schema: ${err.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ")}`;
  }
  // Divergência de fidelidade (#380): o motivo concreto vive no context.
  if (err instanceof PalpiteError && typeof err.context.reason === "string") {
    detail = `${detail} (${err.context.reason})`;
  }
  // Erro de DB traz a query inteira na mensagem: corta pra caber no card.
  return `${SYNTHESIS_FAILED_MESSAGE} Motivo: ${detail.slice(0, 300)}`;
}

// Mapeia QUALQUER erro pra mensagem amigável de UI. PredictError reusa o
// friendlyMessage; o resto (inesperado: DB etc.) cai numa cópia genérica. Fica
// server-side (passado pro orquestrador e pro pré-warm) — nunca vaza pro cliente.
function friendlyMessageFromUnknown(
  err: unknown,
  ctx: MessageContext = {},
): string {
  if (err instanceof PredictError) return friendlyMessage(err, ctx);
  if (err instanceof AnalysisDeadlineError) return DEADLINE_MARKET_MESSAGE;
  return "Falha temporária ao gerar análise. Tente novamente.";
}

type RunSlotBudget =
  | { ok: false; error: string }
  // `units` = quantas unidades de cobrança cabem no dia (a 1ª já paga);
  // `acquireSlot` = o pedido de slot do fan-out.
  | { ok: true; units: number; acquireSlot: () => Promise<SlotGrant> };

// Rate-limit dos fan-outs (#524, review e re-review). O 1º slot é cobrado AQUI, de
// forma atômica (checkAnalysisRateLimit consome), ANTES de qualquer gasto de cota de
// terceiros (pré-warm de odds, The Odds API / API-Football / JEV dentro do predict):
// sem isso, N POSTs paralelos com 1 slot restante pré-aqueceriam todos, e um run que
// falha inteiro antes do LLM seria repetível sem limite. Negado ou fail-closed →
// aborta o run. Os slots 2..N são cobrados sob demanda, logo antes de cada chamada
// paga (hook do predict), e a 1ª chamada paga usa o slot já cobrado — o limiter não
// devolve slot, então mercado pulado por prazo não queima slot além do 1º.
async function chargeRunBudget(
  userId: string,
  role: string | undefined,
): Promise<RunSlotBudget> {
  const first = await checkAnalysisRateLimit(userId, role);
  if (first.reason === "fail-closed") {
    // KV ausente p/ não-admin: indisponível (não um teto real).
    return { ok: false, error: ANALYSES_UNAVAILABLE_MESSAGE };
  }
  if (!first.ok) {
    return {
      ok: false,
      error: `Você atingiu o limite de ${first.limit} análises por dia. Tente novamente amanhã.`,
    };
  }
  let prepaid = true;
  return {
    ok: true,
    // Upstash em timeout falha ABERTO com `remaining:0` sem significado: libera todas
    // as unidades (como o fail-open por unidade de antes) — os slots 2..N ainda são
    // cobrados de forma atômica pelo acquireSlot, que para o run se o teto bater.
    units: first.reason === "timeout" ? Infinity : 1 + first.remaining,
    acquireSlot: async () => {
      if (prepaid) {
        prepaid = false;
        return { ok: true };
      }
      // `reason` repassado pra o fail-closed virar "indisponível", não "limite atingido".
      const rl = await checkAnalysisRateLimit(userId, role);
      return {
        ok: rl.ok,
        ...(rl.reason === "fail-closed" ? { reason: rl.reason } : {}),
      };
    },
  };
}

// Separa o que rodou (ok ou falha real) do que NÃO rodou (prazo, slot) — este vai
// pro fim da lista de erros da view, depois das falhas reais.
function splitNotRun(outcomes: FanOutOutcome[]): {
  ran: FanOutOutcome[];
  notRun: { marketKey: string; message: string }[];
} {
  const ran: FanOutOutcome[] = [];
  const notRun: { marketKey: string; message: string }[] = [];
  for (const o of outcomes) {
    if (!o.ok && o.notRun) {
      notRun.push({ marketKey: o.marketKey, message: o.message });
    } else {
      ran.push(o);
    }
  }
  return { ran, notRun };
}

// Resolve extraLines pra UM mercado — port VERBATIM do bloco inline do analyzeMatch
// (L166-174), sem reler a flag (vem por parâmetro). Descriptor-driven, SEM literal de
// mercado: getCartridge(extraLines) devolve a variante onde existir (over_under→v3),
// `candidateLines` a distingue da base, `coveredLeagues` restringe às ligas validadas.
// analyzeMatch NÃO adota este helper neste PR (mantém o single-market intocado/golden).
function resolveExtraLines(
  marketKey: string,
  league: string,
  flagEnabled: boolean,
): boolean {
  const d = getCartridge(marketKey, { extraLines: flagEnabled }).descriptor;
  return (
    flagEnabled &&
    d.candidateLines !== undefined &&
    (d.coveredLeagues === undefined ||
      d.coveredLeagues.some((l) => l === league))
  );
}

/**
 * Fan-out cross-mercado: analisa TODOS os mercados ativos do jogo (audiência ∩ liga),
 * uma predição REAL por mercado (cada uma logada em ai_calls), ranqueadas no cliente.
 *
 * Ordem dos gates é LOAD-BEARING: TODOS os gates grátis (auth, acesso, flag re-check, jogo,
 * analisabilidade, candidatos-vazios) vêm ANTES do rate-limit, pra um POST flag-off ou um
 * jogo sem mercado NUNCA queimar um slot diário. O rate-limit cobra 1 slot POR chamada paga
 * (#492): o 1º antes de qualquer gasto, os demais sob demanda, logo antes de cada chamada
 * (#524 review, chargeRunBudget). Best-of-successful: 1 mercado
 * falho não derruba o run. Prazo do run: ACTION_BUDGET_MS a partir daqui (lib/ai/deadline.ts).
 */
export async function analyzeBestBet(
  _prev: AnalyzeBestBetResult | null,
  formData: FormData,
): Promise<AnalyzeBestBetResult> {
  const runDeadline = actionDeadline();
  const matchId = String(formData.get("matchId") ?? "");
  if (!matchId) {
    return { ok: false, error: "matchId ausente" };
  }
  if (!z.uuid().safeParse(matchId).success) {
    return { ok: false, error: "Identificador de jogo inválido." };
  }
  // Contexto extra (#565): gate grátis, antes do auth. CRLF vira LF antes de medir (o
  // contador do cliente conta LF). Curto demais = sem contexto.
  const contextRaw = normalizeReasonText(formData.get("userContext"));
  const contextText = typeof contextRaw === "string" ? contextRaw.trim() : "";
  if (contextText.length > MAX_CONTEXT_CHARS) {
    return { ok: false, error: "O contexto extra passou de 1.000 caracteres." };
  }
  const userText = contextText.length >= MIN_CONTEXT_CHARS ? contextText : "";
  const session = await auth();
  if (!session?.user?.id) {
    return { ok: false, error: "Faça login para analisar." };
  }
  const access = await getUserAccessState(session.user.id);
  if (!access) {
    return { ok: false, error: "Sua sessão expirou. Faça login novamente." };
  }
  // Compõe com o floor do env (ADR 0023 §3/§6, #276): um e-mail no floor é permitido
  // mesmo com `allowed=false` no DB — espelha o gate do analyzeMatch.
  if (!access.allowed && !isEmailAllowed(session.user.email)) {
    return {
      ok: false,
      error: "Seu acesso está bloqueado. Fale com o administrador.",
    };
  }
  // Flag re-check server-side ANTES de qualquer spend E antes do incremento do
  // rate-limit (server actions são POST chamáveis fora do layout): flag-off = recurso
  // indisponível, sem queimar slot.
  const bestBetEnabled = await getEnableBestBetFanOut();
  if (!bestBetEnabled) {
    return { ok: false, error: "Recurso indisponível." };
  }
  const match = await getMatchById(matchId);
  if (!match) {
    return { ok: false, error: "Jogo não encontrado." };
  }
  const isAdmin = session.user.role === "admin";
  const overrideRaw = String(formData.get("modelOverride") ?? "");
  const modelOverride: AIModelId | undefined =
    modelChoiceForAudience(overrideRaw, isAdmin) ?? undefined;
  // Ao vivo (#594): depois do apito o estado é relido no servidor (≤ 2 min; senão uma
  // busca). Antes do apito nada é lido e o caminho de pré-jogo segue intacto; com a
  // flag desligada o gate abaixo responde como antes.
  const live = await loadActionLiveContext(match);
  const phase = matchPhase(match, live.state, live.now, {
    liveMode: live.liveMode,
  });
  if (phase.kind !== "pre" && live.liveMode) {
    return analyzeBestBetLive({
      match,
      live,
      phase,
      pageLive: livePageRefusal(formData) === null,
      userId: session.user.id,
      role: session.user.role,
      isAdmin,
      modelOverride,
      runDeadline,
    });
  }
  const notAnalyzable = capabilityGateMessage("analyze", match);
  if (notAnalyzable) {
    return { ok: false, error: notAnalyzable };
  }
  // Candidatos = audiência ∩ cobertura de liga (a MESMA expressão do analyzeMatch +
  // page.tsx). Cap retendo Tier-1 (over/under + 1X2) p/ teto de LLM calls.
  const candidates = capCandidates(
    marketsForLeague(await marketsForAudience(isAdmin), match.league),
    MAX_FANOUT_MARKETS,
  );
  if (candidates.length === 0) {
    return { ok: false, error: "Nenhum mercado disponível para este jogo." };
  }
  setProgressMarketLabels(candidates);
  // Linhas extras (#175): flag SEPARADA (enable_over_under_extra_lines), NÃO a do
  // best-bet. Leitura grátis → ANTES do 1º slot. Resolvida UMA vez por mercado no
  // FanOutMarket — o MESMO valor alimenta o pré-warm e o predict (senão predict
  // resolveria um cartucho diferente do aquecido).
  const extraLinesEnabled = await getEnableOverUnderExtraLines();
  // Motor (ADR 0041 §5), lido UMA vez por run (leitura grátis → antes do 1º slot):
  // decide a cobrança de slots e o fan-out. No code_jev ele fica fixado pro fan-out
  // inteiro (predictForBestBet recebe o motor); no 'llm' cada predict() relê o flag
  // (caminho de hoje).
  const engine = await readAnalysisEngine();
  // Kill-switch do fan-out paralelo (leitura grátis → antes do 1º slot).
  const parallel = await getEnableParallelFanOut();
  // Contexto extra (#565): só no motor code_jev e com o kill-switch ligado. Sem texto, a
  // flag nem é lida. Leitura grátis → antes do 1º slot.
  const contextAllowed =
    userText !== "" && engine === "code_jev" && (await getEnableUserContext());
  const markets: FanOutMarket[] = candidates.map((c) => ({
    marketKey: c.key,
    extraLines: resolveExtraLines(c.key, match.league, extraLinesEnabled),
  }));
  // Rate-limit POR CHAMADA PAGA (#492 / Report 01 #3, #512, #524 review): 1 slot = 1
  // chamada paga. No motor 'llm' cada mercado é uma unidade (1 predict() pago cada). No
  // 'code_jev' os mercados decididos em código formam UMA unidade (só o escolhido é
  // narrado — 1 slot, ADR 0041 §4; a 2ª tentativa da narração, #669, não cobra outro),
  // na posição do 1º deles; os demais (placar exato/scorer/assist) seguem 1 slot cada.
  //
  // O 1º slot é cobrado aqui, ANTES do pré-warm e de qualquer busca (chargeRunBudget); os
  // demais, sob demanda antes de cada chamada paga. As unidades são cortadas no que resta
  // do dia, pra o pré-warm de odds não gastar crédito da The Odds API num mercado que não
  // teria slot.
  //
  // Budget parcial: DEGRADA como o analyzeMarkets (roda os concedidos, a cauda vira
  // "indisponível" na view) em vez de recusar. Seguro pra semântica de "melhor aposta": o
  // rank é por-entry (independente dos irmãos) e o painel já é best-of-successful — um
  // mercado não analisado aparece em "Mercados indisponíveis" com o motivo, então o "melhor"
  // fica explicitamente limitado aos analisados. A ordem de `candidates` (marketsForAudience,
  // capCandidates Tier-1-first) faz over/under + 1X2 serem os primeiros concedidos.
  const units = groupSlotUnits(
    markets,
    engine === "code_jev" ? isCodeJevFanOutMarket : () => false,
  );
  const budget = await chargeRunBudget(session.user.id, session.user.role);
  if (!budget.ok) return { ok: false, error: budget.error };
  const grantedKeys = new Set(
    units.slice(0, budget.units).flatMap((unit) => unit.map((m) => m.marketKey)),
  );
  const rateLimitedErrors = markets
    .filter((m) => !grantedKeys.has(m.marketKey))
    .map((m) => ({
      marketKey: m.marketKey,
      message: RATE_LIMITED_MARKET_MESSAGE,
    }));
  // FanOut só sobre os que cabem no que resta do dia (na ordem-base) → nenhum predict() nem
  // crédito de odds num mercado que já nasce sem slot.
  const fanOut = markets.filter((m) => grantedKeys.has(m.marketKey));
  // Prazo (#524 review): o fan-out para SYNTHESIS_RESERVE_MS antes do prazo do run, pra a
  // síntese ainda rodar sobre o que terminou; o que não coube vira "Tempo esgotado".
  const fanOutDeadline = runDeadline - SYNTHESIS_RESERVE_MS;
  // Contexto extra (#565): a extração (1 Haiku, logada em ai_calls, sem unidade extra no
  // limite do dia) parte agora, depois da cobrança, só se algum mercado concedido é
  // decidido em código, e corre junto do pré-aquecimento e do JEV. O predict a espera
  // depois do JEV. Nunca rejeita; tem teto próprio.
  const userContextP =
    contextAllowed && fanOut.some(isCodeJevFanOutMarket)
      ? startAnalysisContextExtraction({
          text: userText,
          teams: { home: match.homeTeam, away: match.awayTeam },
          matchId,
          userId: session.user.id,
          fanOutDeadline,
        })
      : undefined;
  // Pré-aquece os mercados *additional* (btts/dupla chance/over_under multi-linha): o
  // descriptor EFETIVO sai do MESMO m.extraLines do FanOutMarket. Cada um numa chamada
  // própria (ensureOddsSnapshotsFresh hard-throws em seed faltante) → a falha de um vira
  // erro POR mercado, sem abortar os irmãos. Teto de créditos additional/run.
  const additional = fanOut
    .map((m) => ({
      marketKey: m.marketKey,
      descriptor: getCartridge(m.marketKey, { extraLines: m.extraLines })
        .descriptor,
    }))
    .filter((x) => x.descriptor.oddsSource === "additional");
  // Teto de créditos: nunca pré-aquece mais que MAX_ADDITIONAL_FETCHES. Um mercado
  // cortado aqui CONTINUA no fanOut → runFanOut chama predict() pra ele, mas predict
  // lança "sem snapshot fresco" ANTES da chamada Anthropic (sem gasto de LLM, crédito nem
  // slot). Hoje inalcançável (≤3 additional por liga); move junto com MAX_FANOUT_MARKETS.
  const additionalToFetch =
    additional.length > MAX_ADDITIONAL_FETCHES
      ? additional.slice(0, MAX_ADDITIONAL_FETCHES)
      : additional;
  console.info(
    JSON.stringify({
      scope: "analyzeBestBet",
      matchId,
      engine,
      candidates: candidates.length,
      granted: fanOut.length,
      rateLimited: rateLimitedErrors.length,
      additionalFetches: additionalToFetch.length,
      parallel,
    }),
  );
  // Notícias (#672, PLAN-672 §7): o lote guardado pelo cron da base, quando há um usável e
  // fresco, é a fonte do número (o predict code_jev aplica) E do texto (a síntese), lido
  // uma vez aqui. Sem lote, o caminho de hoje (#670): a busca ao vivo depende só do jogo,
  // então no modo paralelo parte agora (depois do 1º slot, como todo gasto) e corre junto
  // do fan-out; no serial, a síntese busca no fim. Nunca rejeita.
  const newsResolved = await resolveMatchNews(
    match,
    { userId: session.user.id, matchId },
    runDeadline,
    { startLive: parallel },
  );
  const news = newsResolved.outcome;
  // Em qualquer saída do run (todos os mercados falharam, síntese pulada por prazo, erro
  // inesperado), a busca paga termina depois da resposta e a row de ai_calls dela é
  // gravada, sem segurar a resposta.
  if (news && !newsResolved.stored) after(() => news);
  const messageContext = messageContextFor(isAdmin);
  const mapError = (err: unknown) => friendlyMessageFromUnknown(err, messageContext);
  const preWarmErrors: { marketKey: string; message: string }[] = [];
  const preWarmStep = additionalToFetch.length > 0 ? beginStep(STEPS.odds) : null;
  for (const { marketKey: mk, descriptor } of additionalToFetch) {
    try {
      await ensureOddsSnapshotsFresh(match, { markets: [descriptor] });
    } catch (err) {
      preWarmErrors.push({ marketKey: mk, message: mapError(err) });
    }
  }
  if (preWarmErrors.length === additionalToFetch.length) preWarmStep?.fail();
  else preWarmStep?.done();
  // Fan-out (paralelo ou serial, flag): predict() por mercado concedido (a única porta pro
  // LLM), best-of-successful.
  // code_jev (#512): decide todos em código e narra só o escolhido (1 chamada paga).
  const { acquireSlot } = budget;
  const fanOutBase = {
    matchId,
    userId: session.user.id,
    isAdmin,
    modelOverride,
    ...(userContextP ? { userContextP } : {}),
    // Sempre explícito (null = sem lote): o predict nunca relê o memo (TTL 60s) no meio
    // do run e aplica um lote que a síntese não viu, nem emite um 2º passo de notícias.
    news: newsResolved.stored,
  };
  const fanOutResult =
    engine === "code_jev"
      ? await runCodeJevFanOut(fanOutBase, fanOut, mapError, acquireSlot, {
          deadlineAt: fanOutDeadline,
          parallel,
        })
      : {
          outcomes: await runFanOut(fanOutBase, fanOut, mapError, {
            deadlineAt: fanOutDeadline,
            acquireSlot,
            parallel,
          }),
          news: null,
        };
  const allOutcomes = fanOutResult.outcomes;
  // Passo de notícias do lote guardado UMA vez (ajuste 5): o predict code_jev já emitiu
  // (com o "· K viraram fator") quando o fan-out devolve as notícias que aplicou; senão
  // (motor 'llm', code_jev que falhou antes do bloco 5.6), a action emite só a leitura.
  if (newsResolved.stored && !fanOutResult.news) {
    noteStoredNewsStep(newsResolved.stored, match);
  }
  // Não analisados (prazo / slot negado no meio do run) vão pra lista de indisponíveis,
  // depois das falhas reais e antes da cauda sem slot.
  const { ran: outcomes, notRun } = splitNotRun(allOutcomes);
  // Aviso do contexto extra a partir do que de fato aconteceu no run (a extração já
  // terminou: o predict a esperou, ou o teto venceu).
  const contextNotice = !userText
    ? undefined
    : !contextAllowed
      ? CONTEXT_UNAVAILABLE_NOTICE
      : !userContextP
        ? CONTEXT_NOT_USED_NOTICE
        : analysisContextNotice(
            await userContextP,
            outcomes.flatMap((o) => (o.ok ? [o.result.prediction.judgments] : [])),
          );
  // Custo por análise bem-sucedida (lê a aiCall pra exibir).
  const aiCallByMarketKey = new Map<
    string,
    { costUsd: string | number } | null
  >();
  for (const o of outcomes) {
    // Mercado não narrado (code_jev): a aiCall é a da narração de outro card → sem custo aqui.
    if (o.ok && !o.sharesAiCall) {
      const aiCall = await getAiCallById(o.result.prediction.aiCallId);
      aiCallByMarketKey.set(
        o.marketKey,
        aiCall ? { costUsd: aiCall.costUsd } : null,
      );
    }
  }
  const view = toBestBetView(
    outcomes,
    aiCallByMarketKey,
    preWarmErrors,
    [...notRun, ...rateLimitedErrors],
    displayTeams(match),
  );
  if (view.entries.length === 0) {
    // Todos falharam → estado de erro (espelha o total-failure do analyzeMatch), NÃO um
    // sucesso vazio. O run pode ter pago ≤N calls (e os mesmos N slots) — surge como erro.
    return {
      ok: false,
      error: await withLiveRaceCopy(
        view.errors[0]?.message ?? "Nenhum mercado pôde ser analisado.",
      ),
    };
  }
  // PASSO DE SÍNTESE (ADR 0030 / #353): turna as N análises numa manchete. Roda DENTRO
  // do mesmo run (sem slot próprio — ver Report 01 #3), sobre o FanOutOutcome[] EM MEMÓRIA — sem
  // re-query. NULLABLE é LOAD-BEARING: a síntese roda DEPOIS de até MAX_FANOUT_MARKETS
  // predict() PAGOS; se ela falhar, o fan-out pago NÃO pode ser descartado.
  const { palpite, palpiteError } = await synthesizeHeadline({
    scope: "analyzeBestBet",
    matchId,
    userId: session.user.id,
    isAdmin,
    analyses: summarizeAnalysesForSynthesis(outcomes),
    // Prazo do run inteiro: a reserva do fan-out é o que sobra pra ela.
    deadlineAt: runDeadline,
    news,
    displayTeams: displayTeams(match),
  });
  revalidatePath(`/match/${matchId}`);
  revalidatePath("/jogos");
  return {
    ok: true,
    view,
    palpite,
    ...(palpiteError === undefined ? {} : { palpiteError }),
    ...(contextNotice === undefined ? {} : { contextNotice }),
  };
}

/**
 * "Analisar com IA" com o jogo rolando (#594, PLAN-580 §8.2): os mesmos gates grátis já
 * passaram (auth, acesso, flag do fan-out, jogo); aqui o estado relido, a flag do modo
 * ao vivo e o modelo em jogo (`modelReady`), e só então 1 unidade do limite do dia (a
 * mesma do best bet code_jev de pré-jogo: 1 chamada paga, a narração). Sem odd, sem
 * notícias e sem "Contexto extra" (o campo some ao vivo; um texto que chegue é
 * descartado). Nenhum caminho daqui toca a The Odds API.
 */
async function analyzeBestBetLive(args: {
  match: NonNullable<Awaited<ReturnType<typeof getMatchById>>>;
  live: ActionLiveContext;
  phase: MatchPhase;
  // A página foi montada com o jogo rolando (form `pageLive=1`).
  pageLive: boolean;
  userId: string;
  role: string | undefined;
  isAdmin: boolean;
  modelOverride: AIModelId | undefined;
  runDeadline: number;
}): Promise<AnalyzeBestBetResult> {
  const { match, live, phase, isAdmin } = args;
  const state = live.state;
  // Página de pré-jogo (aberta antes do apito): pede para atualizar, sem cobrar. O
  // "Contexto extra" dela não vale ao vivo e a leitura ao vivo não aparece nela.
  const freeGate = liveFreeGate(match, live, args.pageLive);
  if (freeGate) return { ok: false, error: freeGate };
  noteStep(STEPS.liveState);
  const scoreline = await inPlayModelFor(match, live, phase);
  const gate = capabilityGateMessage("analyze", match, {
    now: live.now,
    state,
    liveMode: live.liveMode,
    modelReady: scoreline !== null,
  });
  if (gate) return { ok: false, error: gate };
  if (!state || !scoreline) {
    // Inalcançável com o gate acima (modelReady exige os dois); fail-closed.
    return { ok: false, error: NO_IN_PLAY_MODEL_MESSAGE };
  }
  const liveMarkets: readonly string[] = IN_PLAY_MARKETS;
  const marketKeys = marketsForLeague(await marketsForAudience(isAdmin), match.league)
    .map((c) => c.key)
    .filter((k) => liveMarkets.includes(k));
  if (marketKeys.length === 0) {
    return { ok: false, error: "Nenhum mercado disponível para este jogo." };
  }
  const budget = await chargeRunBudget(args.userId, args.role);
  if (!budget.ok) return { ok: false, error: budget.error };
  console.info(
    JSON.stringify({
      scope: "analyzeBestBet",
      matchId: match.id,
      live: true,
      markets: marketKeys.length,
    }),
  );
  let results: Awaited<ReturnType<typeof predictInPlay>>;
  try {
    results = await predictInPlay({
      matchId: match.id,
      userId: args.userId,
      isAdmin,
      modelOverride: args.modelOverride,
      marketKeys,
      state,
      scoreline,
      now: live.now,
      deadlineAt: args.runDeadline - SYNTHESIS_RESERVE_MS,
    });
  } catch (err) {
    console.error(
      JSON.stringify({
        scope: "analyzeBestBet",
        matchId: match.id,
        live: true,
        error: "predict_in_play_failed",
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    // Uma falha no meio (prazo, corrida) pode vir depois de leituras já gravadas: a
    // página mostra o que ficou salvo.
    revalidatePath(`/match/${match.id}`);
    return {
      ok: false,
      error: friendlyMessageFromUnknown(err, messageContextFor(isAdmin)),
    };
  }
  const outcomes: FanOutOutcome[] = results.map((r) => ({
    ok: true,
    marketKey: r.marketKey,
    result: r.result,
    ...(r.narrated ? {} : { sharesAiCall: true as const }),
  }));
  const aiCallByMarketKey = new Map<string, { costUsd: string | number } | null>();
  for (const r of results) {
    if (!r.narrated) continue;
    const aiCall = await getAiCallById(r.result.prediction.aiCallId);
    aiCallByMarketKey.set(r.marketKey, aiCall ? { costUsd: aiCall.costUsd } : null);
  }
  const view = toBestBetView(outcomes, aiCallByMarketKey, [], [], displayTeams(match));
  // Síntese ao vivo (cartucho palpites_live) sobre a leitura recém-feita, sem notícias. Sem
  // unidade própria, como no pré-jogo.
  const { palpite, palpiteError } = await synthesizeHeadline({
    scope: "analyzeBestBet",
    matchId: match.id,
    userId: args.userId,
    isAdmin,
    analyses: summarizeAnalysesForSynthesis(outcomes),
    deadlineAt: args.runDeadline,
    live: liveSynthesisContext(state, scoreline, live.now),
  });
  revalidatePath(`/match/${match.id}`);
  revalidatePath("/jogos");
  return {
    ok: true,
    view,
    palpite,
    ...(palpiteError === undefined ? {} : { palpiteError }),
  };
}

// O momento da síntese ao vivo: o estado relido, o modelo em jogo e a frase do minuto.
function liveSynthesisContext(
  state: InPlayState,
  scoreline: InPlayScoreline,
  now: Date,
): GenerateLivePalpiteArgs["live"] {
  // O modelo em jogo só existe com placar (resolveInPlaySlipModel), então o placar é o
  // do estado.
  const score = state.score ?? scoreline.inPlay.score;
  return {
    state: { ...state, score },
    scoreline,
    moment: liveMomentPhrase({
      statusShort: state.statusShort,
      minuteLabel: state.minuteLabel ?? scoreline.inPlay.minuteLabel,
    }),
    now,
  };
}

// Portões grátis do ao vivo, ANTES de resolver o modelo em jogo (que lê o banco): a
// fase (como se houvesse modelo; o portão com o modelo roda depois) e a página de
// pré-jogo velha.
function liveFreeGate(
  match: NonNullable<Awaited<ReturnType<typeof getMatchById>>>,
  live: ActionLiveContext,
  pageLive: boolean,
): string | null {
  const phaseGate = capabilityGateMessage("analyze", match, {
    now: live.now,
    state: live.state,
    liveMode: live.liveMode,
    modelReady: true,
  });
  if (phaseGate) return phaseGate;
  return pageLive ? null : LIVE_STALE_PAGE_COPY;
}

// O modelo em jogo quando a fase deixa ler (in_play/intervalo com estado bom); senão null.
async function inPlayModelFor(
  match: NonNullable<Awaited<ReturnType<typeof getMatchById>>>,
  live: ActionLiveContext,
  phase: MatchPhase,
): Promise<InPlayScoreline | null> {
  const state = live.state;
  return state &&
    phase.actionable &&
    (phase.kind === "in_play" || phase.kind === "half_time")
    ? trackStep(
        STEPS.liveModel,
        () => resolveInPlaySlipModel(match, state),
        (s) => (s === null ? { status: "failed" } : undefined),
      )
    : null;
}

type HeadlineOutcome = {
  palpite: PalpiteHeadlineView | null;
  // Só quando `palpite` é null.
  palpiteError?: string;
};

// Síntese → manchete, compartilhada pelo run completo e pelo "gerar só o palpite". Nunca
// lança: falha vira palpite:null + palpiteError (log no servidor). Haiku (default do gerador).
async function synthesizeHeadline(args: {
  scope: string;
  matchId: string;
  userId: string;
  isAdmin: boolean;
  analyses: MarketAnalysisSummary[];
  deadlineAt: number;
  // Notícias já resolvidas pelo run (lote guardado, ou busca ao vivo no modo paralelo);
  // ausente = a síntese resolve.
  news?: Promise<NewsFetchOutcome>;
  // Palpite ao vivo (#594): cartucho palpites_live, sem notícias.
  live?: GenerateLivePalpiteArgs["live"];
  // Nome de exibição dos times pro texto de template e o "Ver raciocínio" (#668).
  displayTeams?: { home: string; away: string };
}): Promise<HeadlineOutcome> {
  const { scope, matchId, isAdmin } = args;
  const spec = synthesisStep(args.live !== undefined);
  try {
    // Sem tempo pra uma chamada Haiku antes do prazo do run: pula a síntese limpa (o
    // gerador nem é chamado → sem row de ai_calls).
    if (!canFitCall(args.deadlineAt, "fast")) {
      noteStep(spec, "skipped");
      throw new AnalysisDeadlineError();
    }
    const step = beginStep(spec);
    const result = await (args.live
      ? generateLivePalpites({
          matchId,
          userId: args.userId,
          analyses: args.analyses,
          live: args.live,
          modelOverride: UTILITY_MODEL_ID,
          deadlineAt: args.deadlineAt,
        })
      : generatePalpites({
          matchId,
          userId: args.userId,
          analyses: args.analyses,
          modelOverride: UTILITY_MODEL_ID,
          deadlineAt: args.deadlineAt,
          news: args.news,
          ...(args.displayTeams ? { displayTeams: args.displayTeams } : {}),
        })
    ).catch((err: unknown) => {
      step.fail();
      throw err;
    });
    // As linhas settleable recém-gravadas estão TODAS pendentes (sem outcome) → badge
    // null. NARROW-not-cast (#354 / blocker §3.2): `params` é a union larga do jsonb;
    // estreitamos via ExactScoreParamsSchema.safeParse (prefer-skip: params ruins →
    // manchete null em vez de render quebrado). As dimensões (margin/clean_sheet/…) vêm
    // do MESMO helper que o reload (toDimensionViews) sobre as rows em memória com
    // outcome=null → fresh == reload, sem glitch de sumir-no-fresh-aparecer-no-reload.
    const scoreLine = result.palpites.find((p) => p.type === "exact_score");
    const ps = scoreLine?.params
      ? ExactScoreParamsSchema.safeParse(scoreLine.params)
      : null;
    if (result.palpiteSet.headline && ps?.success) {
      step.done();
      const linesWithPendingOutcome = result.palpites.map((p) => ({
        ...p,
        outcome: null,
      }));
      return {
        palpite: toPalpiteHeadlineView({
          headline: result.palpiteSet.headline,
          probableScore: ps.data,
          outcome: null,
          dimensions: toDimensionViews(linesWithPendingOutcome),
          live: {
            isLive: result.palpiteSet.isLive,
            liveState: result.palpiteSet.liveState,
          },
        }),
      };
    }
    step.fail();
    console.error(
      JSON.stringify({ scope, matchId, error: "synthesis_without_headline" }),
    );
    return {
      palpite: null,
      palpiteError: synthesisFailureMessage(
        new Error("manchete sem placar provável"),
        isAdmin,
      ),
    };
  } catch (err) {
    console.error(
      JSON.stringify({
        scope,
        matchId,
        error: "synthesis_failed",
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    return { palpite: null, palpiteError: synthesisFailureMessage(err, isAdmin) };
  }
}

// ─── Só o palpite, a partir das análises salvas ──────────────────────────────

export type GeneratePalpiteResult =
  | { ok: true; palpite: PalpiteHeadlineView | null; palpiteError?: string }
  | { ok: false; error: string };

/**
 * Refaz SÓ a síntese (manchete) sobre a análise mais recente de cada mercado já salva,
 * sem re-rodar o fan-out pago. Custo: a busca de notícias + a manchete (Haiku). Conta
 * no teto diário de palpites (checkPalpitesRateLimit, fechado sem KV pra não-admin),
 * não no de análises (ADR 0032 §4, adendo). Mesmos gates
 * grátis do analyzeBestBet (auth, acesso, flag, jogo, pré-jogo) antes de qualquer gasto.
 */
export async function generatePalpiteFromAnalyses(
  _prev: GeneratePalpiteResult | null,
  formData: FormData,
): Promise<GeneratePalpiteResult> {
  const deadlineAt = actionDeadline();
  const matchId = String(formData.get("matchId") ?? "");
  if (!z.uuid().safeParse(matchId).success) {
    return { ok: false, error: "Identificador de jogo inválido." };
  }
  const session = await auth();
  if (!session?.user?.id) {
    return { ok: false, error: "Faça login para analisar." };
  }
  const access = await getUserAccessState(session.user.id);
  if (!access) {
    return { ok: false, error: "Sua sessão expirou. Faça login novamente." };
  }
  if (!access.allowed && !isEmailAllowed(session.user.email)) {
    return {
      ok: false,
      error: "Seu acesso está bloqueado. Fale com o administrador.",
    };
  }
  if (!(await getEnableBestBetFanOut())) {
    return { ok: false, error: "Recurso indisponível." };
  }
  const match = await getMatchById(matchId);
  if (!match) {
    return { ok: false, error: "Jogo não encontrado." };
  }
  // Ao vivo (#594): o estado relido no servidor; com a flag ligada e o jogo rolando, a
  // síntese ao vivo sobre as leituras do MESMO momento. Flag desligada: o gate de hoje.
  const live = await loadActionLiveContext(match);
  const phase = matchPhase(match, live.state, live.now, {
    liveMode: live.liveMode,
  });
  const isLiveRun = phase.kind !== "pre" && live.liveMode;
  let liveContext: GenerateLivePalpiteArgs["live"] | undefined;
  let analyses: MarketAnalysisSummary[];
  if (isLiveRun) {
    const freeGate = liveFreeGate(
      match,
      live,
      livePageRefusal(formData) === null,
    );
    if (freeGate) return { ok: false, error: freeGate };
    noteStep(STEPS.liveState);
    const scoreline = await inPlayModelFor(match, live, phase);
    const gate = capabilityGateMessage("analyze", match, {
      now: live.now,
      state: live.state,
      liveMode: live.liveMode,
      modelReady: scoreline !== null,
    });
    if (gate) return { ok: false, error: gate };
    if (!live.state || !scoreline) {
      return { ok: false, error: NO_IN_PLAY_MODEL_MESSAGE };
    }
    const history = await trackStep(STEPS.savedAnalyses, () =>
      getPredictionHistoryForMatch(matchId, session.user.id),
    );
    if (!history.some((row) => row.prediction.isLive)) {
      return { ok: false, error: NO_LIVE_READING_MESSAGE };
    }
    analyses = summarizeSavedAnalysesForSynthesis(
      currentLiveReadings(history, live.state, live.now),
      { live: true },
    );
    if (analyses.length === 0) {
      return { ok: false, error: LIVE_READING_STALE_MESSAGE };
    }
    liveContext = liveSynthesisContext(live.state, scoreline, live.now);
  } else {
    const notAnalyzable = capabilityGateMessage("analyze", match);
    if (notAnalyzable) {
      return { ok: false, error: notAnalyzable };
    }
    analyses = summarizeSavedAnalysesForSynthesis(
      await trackStep(STEPS.savedAnalyses, () =>
        getPredictionHistoryForMatch(matchId, session.user.id),
      ),
    );
    if (analyses.length === 0) {
      return {
        ok: false,
        error: 'Ainda não há análises por mercado deste jogo. Use "Analisar com IA".',
      };
    }
  }
  const isAdmin = session.user.role === "admin";
  const rl = await checkPalpitesRateLimit(session.user.id, {
    failClosed: !isAdmin,
  });
  if (rl.reason === "fail-closed") {
    return { ok: false, error: ANALYSES_UNAVAILABLE_MESSAGE };
  }
  if (!rl.ok) {
    return {
      ok: false,
      error: palpitesLimitMessage(rl.limit),
    };
  }
  const { palpite, palpiteError } = await synthesizeHeadline({
    scope: "generatePalpiteFromAnalyses",
    matchId,
    userId: session.user.id,
    isAdmin,
    analyses,
    deadlineAt,
    ...(liveContext ? { live: liveContext } : {}),
    displayTeams: displayTeams(match),
  });
  revalidatePath(`/match/${matchId}`);
  revalidatePath("/jogos");
  return palpiteError === undefined
    ? { ok: true, palpite }
    : { ok: true, palpite, palpiteError };
}

export type PalpiteHeroResult =
  | AnalyzeBestBetResult
  | GeneratePalpiteResult
  // Outro run deste jogo já em voo (outra aba ou aparelho): nada rodou nem foi cobrado.
  | { ok: false; error: string; busy: true };

/**
 * Ação do form do HERO: o botão clicado manda `intent`. Server action (não um
 * dispatcher no cliente) pra o form funcionar antes do JS carregar — o submitter é
 * postado nativamente. Intent ausente/desconhecido NÃO cai no run pago.
 *
 * Um run por vez por pessoa e jogo, nos dois botões (#701). A trava vem antes de tudo: um
 * segundo run que chegasse a emitir etapas escreveria por cima do marcador do primeiro.
 */
export async function runPalpiteHero(
  _prev: PalpiteHeroResult | null,
  formData: FormData,
): Promise<PalpiteHeroResult> {
  const intent = formData.get("intent");
  const run =
    intent === "palpite"
      ? () => generatePalpiteFromAnalyses(null, formData)
      : intent === "analysis"
        ? () => analyzeBestBet(null, formData)
        : null;
  if (!run) return { ok: false, error: "Ação inválida." };
  const matchId = String(formData.get("matchId") ?? "");
  const lockable = z.uuid().safeParse(matchId).success;
  return withRunLock<PalpiteHeroResult>(
    { userId: lockable ? await lockUserId() : null, scope: `hero:${matchId}` },
    // Pelo envio sem JS (ou a reserva do cliente) ninguém lê as etapas ao vivo, mas o
    // raciocínio gravado com o palpite (ADR 0065) sai igual: o run abre o próprio contexto.
    () => (isTrackingProgress() ? run() : withRunProgress(() => {}, run)),
    () => ({ ok: false, error: RUN_BUSY_MESSAGE, busy: true }),
  );
}

// ─── Análise multi-mercado SELECIONADA pelo usuário (#245) ────────────────────

export type MarketRunStatus = "ok" | "failed" | "rate-limited";

export type MarketRunSummaryItem = {
  marketKey: string;
  marketLabel: string; // label do allowlist server-side, NUNCA do POST
  status: MarketRunStatus;
  message?: string; // failed | rate-limited
};

export type AnalyzeMarketsResult =
  | { ok: true; summaries: MarketRunSummaryItem[] }
  | { ok: false; error: string };

/**
 * Fan-out multi-mercado ESCOLHIDO PELO USUÁRIO (#245) — distinto do analyzeBestBet (#178,
 * fan-out AUTOMÁTICO + best-edge). Aqui o usuário marca QUAIS mercados; TODOS os escolhidos são
 * analisados (sem "melhor" pick), cada um vira sua predição + ai_call (custo por mercado) e
 * aterrissa na sua seção colapsável (#243) via revalidatePath → toMarketAnalysisSections.
 *
 * DINHEIRO REAL: N mercados = N predict() pagos. Como o analyzeBestBet (#492), o rate-limit é
 * cobrado POR MERCADO (N slots) — o AC do #245 exige que custo/rate-limit reflitam N análises.
 * O 1º slot é cobrado antes de qualquer gasto de cota de terceiros; os demais, sob demanda
 * (#524 review): 1 slot logo ANTES de cada chamada paga a partir da 2ª, parando no 1º negado
 * (degrada com graça: os que rodaram ficam, a cauda vira "rate-limited"). Mercado pulado pelo
 * prazo do run ou que falha antes do LLM não cobra slot além do 1º.
 * Spend de pior caso = min(remaining, MAX_FANOUT_MARKETS) chamadas pagas.
 *
 * Ordem dos gates é LOAD-BEARING (igual aos irmãos): TODOS os gates grátis (auth, acesso, jogo,
 * analisabilidade, allowlist de mercado) vêm ANTES do rate-limit, pra um POST forjado/vazio
 * NUNCA queimar um slot diário.
 */
export async function analyzeMarkets(
  _prev: AnalyzeMarketsResult | null,
  formData: FormData,
): Promise<AnalyzeMarketsResult> {
  const runDeadline = actionDeadline();
  const matchId = String(formData.get("matchId") ?? "");
  if (!matchId) {
    return { ok: false, error: "matchId ausente" };
  }
  if (!z.uuid().safeParse(matchId).success) {
    return { ok: false, error: "Identificador de jogo inválido." };
  }
  const session = await auth();
  if (!session?.user?.id) {
    return { ok: false, error: "Faça login para analisar." };
  }
  const access = await getUserAccessState(session.user.id);
  if (!access) {
    return { ok: false, error: "Sua sessão expirou. Faça login novamente." };
  }
  if (!access.allowed && !isEmailAllowed(session.user.email)) {
    return {
      ok: false,
      error: "Seu acesso está bloqueado. Fale com o administrador.",
    };
  }
  const match = await getMatchById(matchId);
  if (!match) {
    return { ok: false, error: "Jogo não encontrado." };
  }
  const notAnalyzable = capabilityGateMessage("analyzeMarkets", match);
  if (notAnalyzable) {
    return { ok: false, error: notAnalyzable };
  }
  const isAdmin = session.user.role === "admin";
  const overrideRaw = String(formData.get("modelOverride") ?? "");
  const modelOverride: AIModelId | undefined =
    modelChoiceForAudience(overrideRaw, isAdmin) ?? undefined;
  // Allowlist server-side: audiência ∩ cobertura de liga (MESMA expressão de analyzeMatch e
  // page.tsx). A seleção do POST é re-validada contra ESTA lista — nunca confiar no cliente.
  const allowed = marketsForLeague(
    await marketsForAudience(isAdmin),
    match.league,
  );
  // Seleção do usuário (N hidden inputs name="marketKeys" → getAll), dedupada e re-validada.
  // `chosen` preserva {key,label} do SERVER (não do POST). Ordem = a de `allowed`
  // (`marketsForAudience`: over_under primeiro = base de exibição do sumário); sob o cap
  // `capCandidates` re-particiona Tier-1-first, mas over_under é Tier-1 → segue 1º (e o cap é
  // inalcançável hoje: o maior conjunto, admin no Brasileirão, tem 7 = MAX_FANOUT_MARKETS). Um marketKey forjado fora da audiência/liga é dropado
  // aqui (sem gastar slot); duplicatas colapsam.
  const requested = new Set(formData.getAll("marketKeys").map((v) => String(v)));
  const chosen = capCandidates(
    allowed.filter((m) => requested.has(m.key)),
    MAX_FANOUT_MARKETS,
  );
  if (chosen.length === 0) {
    return { ok: false, error: "Nenhum mercado válido selecionado." };
  }
  // Kill-switch do fan-out paralelo (leitura grátis → antes do 1º slot). No motor
  // code_jev fica serial: aqui cada predict() resolve os julgamentos JEV sozinho, e só o
  // serial deixa o 2º mercado reusar os do 1º (findReusableJudgments) — em paralelo
  // seriam N chamadas JEV. (O analyzeBestBet compartilha o memo do run e não tem isso.)
  const parallel =
    (await readAnalysisEngine()) !== "code_jev" &&
    (await getEnableParallelFanOut());
  // Rate-limit POR MERCADO: o 1º slot é cobrado AQUI (atômico), antes do pré-warm e de
  // qualquer busca — negado ou fail-closed aborta o run (chargeRunBudget). A seleção é
  // cortada no que resta do dia (`granted` é um PREFIXO de `chosen`,
  // `chosen.slice(granted.length)` a cauda rate-limited); os slots 2..N são cobrados sob
  // demanda, logo antes de cada chamada paga. capCandidates rodou antes →
  // N-selecionados-mas-capados nunca sobre-cobram.
  const budget = await chargeRunBudget(session.user.id, session.user.role);
  if (!budget.ok) return { ok: false, error: budget.error };
  const granted = chosen.slice(0, budget.units);
  const rateLimited = chosen.slice(granted.length);
  // FanOut só sobre os CONCEDIDOS. extraLines resolvido 1× por mercado (mesmo valor alimenta o
  // pré-warm e o predict, senão predict resolveria um cartucho diferente do aquecido).
  const extraLinesEnabled = await getEnableOverUnderExtraLines();
  const fanOut: FanOutMarket[] = granted.map((c) => ({
    marketKey: c.key,
    extraLines: resolveExtraLines(c.key, match.league, extraLinesEnabled),
  }));
  // Pré-aquece os mercados *additional* (btts/dupla chance/over_under multi-linha) — bloco
  // DUPLICADO do analyzeBestBet de propósito: extrair um helper mudaria o console.info
  // (additionalFetches) do analyzeBestBet, path pago golden fora do escopo do #245. Só sobre os
  // CONCEDIDOS (nunca rate-limited) → nenhum crédito da The Odds API gasto num mercado que não
  // vai rodar. Cada um numa chamada própria; falha de um vira erro POR mercado (predict lança
  // "sem snapshot fresco" depois, sem custo de LLM), sem abortar os irmãos. Teto additional/run.
  const additionalDescriptors = fanOut
    .map((m) => getCartridge(m.marketKey, { extraLines: m.extraLines }).descriptor)
    .filter((d) => d.oddsSource === "additional");
  const additionalToFetch =
    additionalDescriptors.length > MAX_ADDITIONAL_FETCHES
      ? additionalDescriptors.slice(0, MAX_ADDITIONAL_FETCHES)
      : additionalDescriptors;
  console.info(
    JSON.stringify({
      scope: "analyzeMarkets",
      matchId,
      candidates: chosen.length,
      granted: granted.length,
      rateLimited: rateLimited.length,
      additionalFetches: additionalToFetch.length,
    }),
  );
  for (const descriptor of additionalToFetch) {
    try {
      await ensureOddsSnapshotsFresh(match, { markets: [descriptor] });
    } catch (err) {
      // Pré-warm falho → o mercado segue no fanOut; predict lança "sem snapshot fresco" ANTES do
      // Anthropic (sem custo) → vira `failed` no outcome com a copy amigável. Só logamos; o
      // outcome já reporta a falha por mercado (sem thread separado de pré-warm errors).
      console.warn(
        JSON.stringify({
          scope: "analyzeMarkets",
          matchId,
          preWarm: descriptor.providerMarketKey,
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }
  // Fan-out (paralelo ou serial, flag): predict() por mercado concedido (a única porta pro
  // LLM), erro isolado por mercado — NÃO best-of-successful (#245 mostra TODOS, sem ranking). Sem síntese aqui: o
  // fan-out usa o prazo do run inteiro; o que não couber vira "Tempo esgotado".
  const messageContext = messageContextFor(isAdmin);
  const outcomes = await runFanOut(
    { matchId, userId: session.user.id, isAdmin, modelOverride },
    fanOut,
    (err) => friendlyMessageFromUnknown(err, messageContext),
    { deadlineAt: runDeadline, acquireSlot: budget.acquireSlot, parallel },
  );
  const labelByKey = new Map(chosen.map((c) => [c.key, c.label]));
  const summaries: MarketRunSummaryItem[] = [
    ...outcomes.map((o) =>
      o.ok
        ? {
            marketKey: o.marketKey,
            marketLabel: labelByKey.get(o.marketKey) ?? o.marketKey,
            status: "ok" as const,
          }
        : {
            marketKey: o.marketKey,
            marketLabel: labelByKey.get(o.marketKey) ?? o.marketKey,
            // Slot negado no meio do run = a mesma cauda "rate-limited" de sempre;
            // prazo esgotado / limiter indisponível / falha real = "failed".
            status:
              o.notRun === "rate-limited"
                ? ("rate-limited" as const)
                : ("failed" as const),
            message: o.message,
          },
    ),
    ...rateLimited.map((c) => ({
      marketKey: c.key,
      marketLabel: c.label,
      status: "rate-limited" as const,
      message: RATE_LIMITED_MARKET_MESSAGE,
    })),
  ];
  // ≥1 mercado foi tentado (granted.length>0). Mesmo se TODOS falharem, mantemos ok:true com o
  // detalhe por-mercado (≠ analyzeBestBet, que vira ok:false em entries vazio): o que rodou já
  // gastou slots e o banner explica qual falhou — uma string de erro única perderia o detalhe. Nenhuma seção
  // nova aparece pros que falharam; revalidate é inócuo nesse caso.
  revalidatePath(`/match/${matchId}`);
  revalidatePath("/jogos");
  return { ok: true, summaries };
}
