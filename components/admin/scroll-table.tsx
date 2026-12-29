import type { ReactNode } from "react";

/**
 * Moldura de tabela que rola pro lado no celular. Tabela só de texto não tem onde o Tab
 * parar, então a própria caixa recebe o foco e rola com as setas (ADR 0076).
 */
export function ScrollTable({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className="overflow-x-auto rounded-md border border-border focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {children}
    </div>
  );
}
