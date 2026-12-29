import type { VoidReason } from "@/db/schema";

// Estado de resultado na TELA (ADR 0056, linha 18 da revisão de design): o selo único
// `ResultBadge` (components/result-badge.tsx) e o filtro de status do desempenho leem
// as palavras daqui. Puro (só import de tipo): seguro em componente "use client". Os
// valores do banco (won/lost/push/void) não mudam; "pending" é o "ainda sem placar" e
// "unchecked" é o `void` que o app gravou por não achar o dado (ADR 0075): a aposta pode
// ter sido boa, só não deu pra conferir.

export type ResultState =
  | "won"
  | "lost"
  | "push"
  | "void"
  | "unchecked"
  | "pending";

export const RESULT_LABEL: Record<ResultState, string> = {
  won: "Acertou",
  lost: "Errou",
  push: "Devolvida",
  void: "Anulada",
  unchecked: "Não conferida",
  pending: "Em aberto",
};

/** `void` por falta de dado, e não porque o jogo não valeu. */
export function isUncheckedVoid(reason: VoidReason | null | undefined): boolean {
  return reason === "no_data" || reason === "no_result";
}

/** O estado na tela de uma linha já liquidada. */
export function settledResultState<R extends "won" | "lost" | "push" | "void">(outcome: {
  result: R;
  voidReason?: VoidReason | null;
}): R | "unchecked" {
  return outcome.result === "void" && isUncheckedVoid(outcome.voidReason)
    ? "unchecked"
    : outcome.result;
}

const VOID_NOTE: Record<VoidReason, string> = {
  walkover: "Resultado decidido fora de campo (W.O.): não tem o que conferir.",
  cancelled: "Jogo cancelado: não valeu.",
  no_result: "O resultado do jogo não chegou até a gente.",
  no_data: "Faltou um dado do jogo pra conferir.",
  no_entry_odd: "Ficou sem a odd de entrada, então não dá pra calcular o lucro.",
};

/** O porquê do `void` automático, em uma frase. Anulada à mão (sem motivo): null. */
export function voidNote(reason: VoidReason | null | undefined): string | null {
  return reason ? VOID_NOTE[reason] : null;
}
