"use client";

import { useBetSlip } from "@/components/bet-slip/bet-slip-provider";
import { Button } from "@/components/ui/button";

// "Explicar com IA" (#562, ADR 0063) sob a avaliação recém-registrada. Só os ids vão
// pro servidor; o estado mora no provider (os dois painéis mostram o mesmo) e só vale
// pros slips DESTE registro: um registro novo esconde a explicação antiga.

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

// A região viva fica montada o tempo todo: o resultado troca o botão DENTRO dela, e o
// leitor de tela anuncia a explicação quando chega.
export function SlipExplain({ slipIds }: { slipIds: string[] }) {
  return (
    <div data-focus-scope aria-live="polite">
      <SlipExplainContent slipIds={slipIds} />
    </div>
  );
}

function SlipExplainContent({ slipIds }: { slipIds: string[] }) {
  const slip = useBetSlip();
  if (!slip) return null;
  const state =
    slip.explainState && sameIds(slip.explainState.slipIds, slipIds)
      ? slip.explainState
      : null;

  if (state?.ok) {
    const { explanation } = state;
    return (
      <div className="flex flex-col gap-3 px-4 pb-3">
        <h3
          tabIndex={-1}
          data-focus-fallback=""
          className="text-meta tracking-eyebrow text-muted-foreground uppercase outline-none"
        >
          explicação com IA
        </h3>
        <p className="text-body-sm text-foreground leading-relaxed tracking-tight">
          {explanation.summary}
        </p>
        {explanation.legs.map((leg, i) => (
          <div key={i} className="flex flex-col gap-1">
            <span className="text-body-sm text-foreground font-medium tracking-tight">
              {leg.label}
            </span>
            <p className="text-body-sm text-foreground leading-relaxed tracking-tight">
              {leg.text}
            </p>
          </div>
        ))}
        {explanation.combo && (
          <div className="flex flex-col gap-1">
            <span className="text-body-sm text-foreground font-medium tracking-tight">
              Combinada (todas juntas)
            </span>
            <p className="text-body-sm text-foreground leading-relaxed tracking-tight">
              {explanation.combo}
            </p>
          </div>
        )}
        <p className="text-meta text-muted-foreground leading-relaxed tracking-tight">
          {explanation.note}
        </p>
      </div>
    );
  }

  return (
    <form
      {...slip.explainForm}
      className="flex flex-col gap-1.5 px-4 pb-3"
    >
      <input type="hidden" name="slipIds" value={JSON.stringify(slipIds)} />
      <Button
        type="submit"
        size="sm"
        variant="outline"
        className="w-fit"
        pending={slip.explaining}
      >
        {slip.explaining ? "Explicando…" : "Explicar com IA"}
      </Button>
      <span className="text-meta text-muted-foreground leading-relaxed tracking-tight">
        A IA explica o porquê dos números acima, sem mudar nenhum. Conta 1 do
        seu limite diário de palpites.
      </span>
      {state && !state.ok && (
        <p
          className="text-body-sm text-destructive tracking-tight"
          role="alert"
        >
          {state.error}
        </p>
      )}
    </form>
  );
}
