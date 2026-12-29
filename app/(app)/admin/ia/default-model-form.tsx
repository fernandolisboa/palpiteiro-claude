"use client";

import { updateDefaultModel } from "@/app/actions/ai-config";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { SELECTABLE_MODELS, type AIModelId } from "@/lib/ai/models";
import { useFormAction } from "@/lib/client/use-form-action";

// O default global vale pra TODOS, então só um modelo `userSelectable` pode ser
// salvo — o server revalida via isModelAllowedForAudience(false) em
// updateDefaultModel (ADR 0013). Um modelo admin-only, em vez de FILTRADO (sumiço
// silencioso), apareceria desabilitado com nota — assim ele não aparece como
// "disponível mas impossível de salvar". A ordem do registry rege a UI.
const DEFAULT_MODEL_OPTIONS = SELECTABLE_MODELS;

// Preço da versão que cada família roda agora, quando é uma adotada (ADR 0062). A
// opção grava a conferida, mas o custo é o da versão em uso; sem entrada aqui, vale o
// preço da conferida do registry.
export type InUsePrices = Partial<
  Record<
    AIModelId,
    { inputPricePerMTok: number; outputPricePerMTok: number; estimated: boolean }
  >
>;

type Props = {
  current: AIModelId;
  inUsePrices?: InUsePrices;
};

export function DefaultModelForm({ current, inUsePrices = {} }: Props) {
  const { state, pending, formProps } = useFormAction(updateDefaultModel);

  return (
    // key = valor persistido: remontar quando o servidor devolve o valor novo leva os
    // campos não controlados pro valor salvo. Uma recusa não limpa nada (useFormAction).
    <form key={current} {...formProps} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1">
        <span className="font-mono text-meta uppercase tracking-label text-muted-foreground">
          modelo padrão global
        </span>
        <div className="max-w-aside">
          <Select name="modelId" defaultValue={current}>
            {DEFAULT_MODEL_OPTIONS.map((m) => {
              const price = inUsePrices[m.id] ?? m;
              return (
                <option
                  key={m.id}
                  value={m.id}
                  // Admin-only (userSelectable:false) NÃO pode virar padrão global —
                  // renderiza desabilitado com nota em vez de sumir (feedback visual).
                  disabled={!m.userSelectable}
                >
                  {m.label} — ${price.inputPricePerMTok}/${price.outputPricePerMTok} por 1M
                  {inUsePrices[m.id]?.estimated ? " (estimado)" : ""}
                  {m.userSelectable
                    ? ""
                    : " (admin-only — indisponível como padrão)"}
                </option>
              );
            })}
          </Select>
        </div>
      </label>

      <p className="text-body-sm text-muted-foreground">
        Define o modelo usado por padrão em toda análise. Vale para todos os
        usuários, sem redeploy. Admins podem sobrescrever por análise na página
        do jogo.
      </p>

      <Button type="submit" disabled={pending} className="w-fit">
        {pending ? "Salvando…" : "Salvar padrão"}
      </Button>

      {state &&
        (state.ok ? (
          <p className="text-body text-edge-fg" role="status" aria-live="polite">
            Padrão salvo.
          </p>
        ) : (
          <p
            className="text-body text-destructive"
            role="alert"
            aria-live="assertive"
          >
            {state.error}
          </p>
        ))}
    </form>
  );
}
