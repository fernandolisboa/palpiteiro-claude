import { aiCalls } from "@/db/schema";
import { db } from "@/lib/db";

import { calculateCost } from "./cost";
import {
  JUDGMENT_PROVIDER_KEY,
  type AIModel,
  type AIProviderKey,
} from "./models";
import type { AiCallStatus } from "./providers/types";

// Logging compartilhado de `ai_calls` (extraído de predict.ts, #315). Genérico —
// ZERO contexto de mercado: tanto `predict()` (recomendações de valor) quanto
// `generatePalpites()` (palpites de engajamento) logam a MESMA tabela de auditoria
// por aqui. `AiCallStatus` é a definição CANÔNICA de `./providers/types` (ADR 0027,
// espelha `aiCallStatusEnum`); este módulo NUNCA o redefine — só o importa e reexporta
// pra os callers manterem um único import-site. Grafo acíclico: logging → types.
export type { AiCallStatus };

const ERROR_MESSAGE_MAX = 2000;

// Trunca prosa pra um teto seguro: o ai_calls.errorMessage é text, mas o issues do
// Zod pode ser enorme. Compartilhado com o write path de palpites (text > 280 →
// truncar, não rejeitar) — uma única fonte da verdade.
export function truncate(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

// Persiste UMA row de erro em `ai_calls` (status != "ok"). O SWALLOW é LOAD-BEARING:
// isto loga um erro que JÁ aconteceu, então a própria falha do insert NUNCA pode
// mascarar o erro primário com um "Failed query: insert into ai_calls" cru — por isso
// try/catch → console.error, NUNCA re-throw. Devolve o id da row (null se o insert
// falhou) pra quem precisa apontar a chamada que falhou (o "Seu palpite", #564, grava o
// id da extração/narração mesmo quando elas caem no template).
export async function persistAiCallError(args: {
  provider: AIProviderKey;
  // null = chamada de SISTEMA (extração das notícias do jogo no cron da base, #672): o
  // CHECK ai_calls_user_id_system_only só aceita isso com prompt_version `match_news_*`
  // (ou TypeSafe/sondagem); qualquer outro insert sem usuário falha e é engolido abaixo.
  userId: string | null;
  matchId: string;
  // O modelo que rodou (`result.servedModel`; o pedido quando não houve chamada).
  model: AIModel;
  inputPayload: Record<string, unknown>;
  outputPayload: Record<string, unknown>;
  inputTokens: number;
  outputTokens: number;
  // Partes do input escritas/lidas no cache (ADR 0071). Ausentes = 0.
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  // Buscas na web cobradas à parte (#701): só no custo, sem coluna própria.
  webSearchRequests?: number;
  latencyMs: number;
  status: AiCallStatus;
  errorMessage: string;
  promptVersion: string;
}): Promise<string | null> {
  const cost = calculateCost({
    model: args.model,
    inputTokens: args.inputTokens,
    outputTokens: args.outputTokens,
    cacheCreationInputTokens: args.cacheCreationInputTokens,
    cacheReadInputTokens: args.cacheReadInputTokens,
    webSearchRequests: args.webSearchRequests,
  });
  // This logs an error that ALREADY happened, so its own failure must not mask
  // the primary error by throwing a raw "Failed query: insert into ai_calls".
  // Swallow + log so the original error surfaces to the caller.
  try {
    const [row] = await db
      .insert(aiCalls)
      .values({
        userId: args.userId,
        matchId: args.matchId,
        provider: args.provider,
        model: args.model.id,
        promptVersion: args.promptVersion,
        inputPayload: args.inputPayload,
        outputPayload: args.outputPayload,
        inputTokens: args.inputTokens,
        outputTokens: args.outputTokens,
        cacheCreationInputTokens: args.cacheCreationInputTokens ?? 0,
        cacheReadInputTokens: args.cacheReadInputTokens ?? 0,
        latencyMs: args.latencyMs,
        costUsd: cost.toFixed(6),
        status: args.status,
        errorMessage: truncate(args.errorMessage, ERROR_MESSAGE_MAX),
      })
      .returning({ id: aiCalls.id });
    return row?.id ?? null;
  } catch (err) {
    console.error(
      JSON.stringify({
        scope: "persistAiCallError",
        matchId: args.matchId,
        error: "ai_call_audit_insert_failed",
        originalStatus: args.status,
        message: err instanceof Error ? err.message : String(err),
      })
    );
    return null;
  }
}

// Loga UMA chamada de julgamentos JEV (ADR 0041 §5) em `ai_calls`, sucesso OU falha:
// provider 'typesafe', output 0 (grátis), custo já calculado pelo chamador
// (calculateJudgmentCost). Mesmo SWALLOW do persistAiCallError: o JEV é fail-open, e
// um insert de auditoria que falha nunca pode derrubar a análise. `userId` null = chamada
// de SISTEMA (JEV do cron da base do modelo, #555): o CHECK ai_calls_user_id_system_only
// só aceita isso com provider TypeSafe, que é o que esta função grava.
export async function persistJudgmentAiCall(args: {
  userId: string | null;
  matchId: string;
  model: string;
  promptVersion: string;
  inputPayload: Record<string, unknown>;
  outputPayload: Record<string, unknown>;
  inputTokens: number;
  latencyMs: number;
  costUsd: number;
  status: AiCallStatus;
  errorMessage: string | null;
}): Promise<string | null> {
  try {
    const [row] = await db
      .insert(aiCalls)
      .values({
        userId: args.userId,
        matchId: args.matchId,
        provider: JUDGMENT_PROVIDER_KEY,
        model: args.model,
        promptVersion: args.promptVersion,
        inputPayload: args.inputPayload,
        outputPayload: args.outputPayload,
        inputTokens: args.inputTokens,
        outputTokens: 0,
        latencyMs: Math.round(args.latencyMs),
        costUsd: args.costUsd.toFixed(6),
        status: args.status,
        errorMessage:
          args.errorMessage === null
            ? null
            : truncate(args.errorMessage, ERROR_MESSAGE_MAX),
      })
      .returning({ id: aiCalls.id });
    return row?.id ?? null;
  } catch (err) {
    console.error(
      JSON.stringify({
        scope: "persistJudgmentAiCall",
        matchId: args.matchId,
        error: "ai_call_audit_insert_failed",
        status: args.status,
        message: err instanceof Error ? err.message : String(err),
      })
    );
    return null;
  }
}
