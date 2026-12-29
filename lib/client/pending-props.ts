import type { MouseEvent } from "react";

/**
 * Props de um `<button>` ocupado (ADR 0076). `disabled` tira o foco do botão que a pessoa
 * acabou de apertar; `aria-disabled` mantém o foco e o leitor de tela lê "Salvando…". O
 * clique é barrado aqui, e isso inclui o Enter num campo do form: o envio implícito passa
 * pelo clique no botão de enviar.
 */
export function pendingProps(
  pending: boolean | undefined,
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void,
) {
  if (!pending) return onClick ? { onClick } : {};
  return {
    "aria-disabled": true as const,
    onClick: (e: MouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
    },
  };
}
