import type { VoidReason } from "@/db/schema";
import type { NormalizedFixtureResult } from "@/lib/providers/sports-data/types";

// Política de anulação automática (#690, ADR 0075): quando um palpite deixa de esperar.
// Pura, sem I/O. Quem busca o resultado e grava é lib/settlement/by-match.ts.

const DAY_MS = 24 * 60 * 60 * 1000;

// Cancelado: folga pro provider corrigir ou a liga remarcar.
export const CANCELLED_VOID_AFTER_MS = 3 * DAY_MS;
// Acabou, mas falta um dado (intervalo, quem marcou primeiro, placar de 90').
export const NO_DATA_VOID_AFTER_MS = 7 * DAY_MS;
// O jogo tem placar, mas a linha continua dando erro: os eventos nem respondem, ou a
// própria linha é inválida.
export const ROW_ERROR_VOID_AFTER_MS = 30 * DAY_MS;
// Adiado ou sumido: a mesma janela em que o sync ainda reconhece o jogo remarcado
// (RESCHEDULE_MAX_SHIFT_MS).
export const NO_RESULT_VOID_AFTER_MS = 60 * DAY_MS;
// O provider nem respondeu (fora do ar, plano vencido): o resultado pode existir, então
// a espera é maior.
export const FAILED_LOOKUP_VOID_AFTER_MS = 120 * DAY_MS;

export type ResultLookup =
  | { answered: true; result: NormalizedFixtureResult | undefined }
  | { answered: false };

type Score = { home: number; away: number };

export type MatchVerdict =
  | {
      state: "final";
      regulationScore: Score;
      halftimeScore: Score | null;
      // Já esperou o bastante por um dado que falta? A linha que depende dele é anulada.
      missingDataExpired: boolean;
      // Já deu erro por tempo demais, qualquer erro? Idem.
      rowErrorExpired: boolean;
    }
  | { state: "void"; reason: VoidReason }
  | { state: "open" }
  | { state: "failed" };

/**
 * O que fazer com tudo que está pendente num jogo. `checkedBefore` = já perguntamos em
 * outro dia; `answeredBefore` = e o provider respondeu. Sem a resposta anterior nada é
 * anulado por falta de dado, senão a primeira rodada depois de uma pane anularia o
 * acumulado inteiro com uma resposta só.
 */
export function judgeMatch(args: {
  lookup: ResultLookup;
  kickoffAt: Date;
  now: Date;
  checkedBefore: boolean;
  answeredBefore: boolean;
}): MatchVerdict {
  const age = args.now.getTime() - args.kickoffAt.getTime();
  const waited = (limitMs: number) => args.answeredBefore && age >= limitMs;

  if (!args.lookup.answered) {
    return args.checkedBefore && age >= FAILED_LOOKUP_VOID_AFTER_MS
      ? { state: "void", reason: "no_result" }
      : { state: "failed" };
  }

  const result = args.lookup.result;
  // Antes do placar: o 3-0 de um W.O. vem como "finished" e com placar.
  if (result?.awarded) return { state: "void", reason: "walkover" };

  if (result?.status === "finished") {
    const missingDataExpired = waited(NO_DATA_VOID_AFTER_MS);
    if (result.regulationScore) {
      return {
        state: "final",
        regulationScore: result.regulationScore,
        halftimeScore: result.halftimeScore ?? null,
        missingDataExpired,
        rowErrorExpired: waited(ROW_ERROR_VOID_AFTER_MS),
      };
    }
    return missingDataExpired
      ? { state: "void", reason: "no_data" }
      : { state: "open" };
  }

  if (result?.status === "cancelled") {
    return age >= CANCELLED_VOID_AFTER_MS
      ? { state: "void", reason: "cancelled" }
      : { state: "open" };
  }

  return waited(NO_RESULT_VOID_AFTER_MS)
    ? { state: "void", reason: "no_result" }
    : { state: "open" };
}
