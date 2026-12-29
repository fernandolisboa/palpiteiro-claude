import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";

// Server action chamada do navegador que NÃO RESPONDE (rede caiu, servidor fora, deploy
// novo) rejeita a promise. Dentro de `useActionState` ou de uma transição, isso sobe pro
// error boundary: a tela inteira cai e leva junto o que a pessoa digitou. Aqui a
// rejeição vira um resultado comum, em português, e a tela fica como está.

/** O que uma action guardada devolve quando não houve resposta. */
export type ActionFailed = { ok: false; error: string };

export type ActionFailureKind = "offline" | "dropped" | "outdated" | "server";

const DEFAULT_HINT = "Tente de novo.";

/**
 * `hint` = o que fazer quando não dá pra saber se o pedido chegou ao servidor. Ação que
 * não pode repetir à toa (registrar aposta, criar bolão, análise paga) manda conferir
 * antes. "Sem internet" só é dito quando o navegador já estava sem rede ANTES do envio:
 * aí o pedido com certeza não saiu.
 */
export function actionFailureMessage(
  kind: ActionFailureKind,
  hint: string = DEFAULT_HINT,
): string {
  switch (kind) {
    case "offline":
      return "Sem internet. Nada foi enviado: tente de novo quando a conexão voltar.";
    case "dropped":
      return `A conexão caiu antes da resposta. ${hint}`;
    case "outdated":
      return "O app foi atualizado com esta página aberta. Recarregue a página e tente de novo.";
    case "server":
      return `Algo falhou do nosso lado. ${hint}`;
  }
}

function failureKind(err: unknown, offlineAtStart: boolean): ActionFailureKind {
  if (offlineAtStart) return "offline";
  if (unstable_isUnrecognizedActionError(err)) return "outdated";
  // `fetch` sem resposta é sempre TypeError (o texto muda por navegador).
  return err instanceof TypeError ? "dropped" : "server";
}

/**
 * Roda a action e troca a rejeição por `onFailure(mensagem)`. `redirect()` e
 * `notFound()` também chegam como rejeição e seguem para o Next.
 */
export async function guardAction<T, F = ActionFailed>(
  run: () => Promise<T>,
  {
    hint,
    onFailure = (error) => ({ ok: false, error }) as F,
  }: { hint?: string; onFailure?: (error: string) => F } = {},
): Promise<T | F> {
  const offlineAtStart = navigator.onLine === false;
  try {
    return await run();
  } catch (err) {
    unstable_rethrow(err);
    console.error("[guardAction] a action não respondeu", err);
    return onFailure(actionFailureMessage(failureKind(err, offlineAtStart), hint));
  }
}
