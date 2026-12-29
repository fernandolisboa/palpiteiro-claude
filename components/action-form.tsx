"use client";

import type { ReactNode } from "react";

import { useFormAction } from "@/lib/client/use-form-action";
import { cn } from "@/lib/utils";

/**
 * `<form>` de página de servidor (ou de menu) cuja action não devolve nada: um botão com
 * campos escondidos. Se a action não responder, o aviso aparece no próprio form em vez
 * de a tela cair no erro da rota.
 */
export function ActionForm({
  action,
  hint,
  className,
  errorClassName,
  children,
}: {
  action: (formData: FormData) => Promise<void>;
  hint?: string;
  className?: string;
  errorClassName?: string;
  children: ReactNode;
}) {
  const { state, formProps } = useFormAction<{ ok: true }>(
    async (_prev, formData) => {
      await action(formData);
      return { ok: true };
    },
    { hint },
  );
  return (
    <form {...formProps} className={className}>
      {children}
      {state && !state.ok && (
        <p role="alert" className={cn("text-body-sm text-destructive", errorClassName)}>
          {state.error}
        </p>
      )}
    </form>
  );
}
