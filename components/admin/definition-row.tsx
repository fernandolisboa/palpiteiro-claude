import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

const LABEL_BASIS = {
  text: "flex-[1_1_15rem]",
  name: "flex-[1_1_8rem]",
} as const;

type Props = {
  label: ReactNode;
  value: ReactNode;
  className?: string;
  /**
   * Largura mínima do label antes de o valor descer pra linha de baixo: "text" pra
   * descrição longa, "name" pra nome ou e-mail. Ausente = sempre na mesma linha.
   */
  wrapBelow?: keyof typeof LABEL_BASIS;
  /** Âncora da busca de configurações (`lib/admin/settings-index.ts`). */
  id?: string;
};

/**
 * Linha label/valor compartilhada do admin (ADR 0029 / #324): frame horizontal
 * (`flex justify-between border-b`) com slots ReactNode — o consumidor controla a
 * tipografia de cada lado. Consolida o frame reimplementado em
 * `predictions/[id]` (Row local), `costs` (3 listas) e `settings` (lista de modelos).
 * As linhas Role/Acesso de `user-admin-controls` são flex-col + action (forma
 * distinta) → NÃO consomem este frame.
 */
export function DefinitionRow({ label, value, className, wrapBelow, id }: Props) {
  return (
    <div
      id={id}
      className={cn(
        "flex items-center justify-between gap-x-4 gap-y-2 border-b border-border py-2",
        wrapBelow && "flex-wrap",
        className
      )}
    >
      {wrapBelow ? (
        <div className={cn("min-w-0 [overflow-wrap:anywhere]", LABEL_BASIS[wrapBelow])}>{label}</div>
      ) : (
        label
      )}
      {value}
    </div>
  );
}
