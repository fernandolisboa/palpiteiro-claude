"use client";

import { useState } from "react";

/**
 * O resultado de uma action fica na tela até o servidor mandar dado diferente do que
 * havia quando ele chegou. Sem isso, o estado da action vence pra sempre: um run por
 * outro caminho (a análise inteira do jogo, por exemplo) atualiza a página e o bloco
 * segue mostrando o resultado antigo.
 *
 * `actionValue` é o objeto guardado no estado da action (null = ainda não rodou ou
 * falhou); `serverValue`, o que a página mandou agora (serializável).
 */
export function useActionStillNewest(
  actionValue: object | null,
  serverValue: unknown,
): boolean {
  const serverKey = JSON.stringify(serverValue);
  const [seen, setSeen] = useState({ actionValue, serverKey });
  const current = seen.actionValue === actionValue ? seen : { actionValue, serverKey };
  if (current !== seen) setSeen(current);
  return actionValue !== null && current.serverKey === serverKey;
}
