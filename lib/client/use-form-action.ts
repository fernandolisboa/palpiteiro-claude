"use client";

import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  type FormEvent,
} from "react";

import { guardAction, type ActionFailed } from "@/lib/client/guard-action";

/**
 * Props do `<form>` que envia sem o reset automático do React 19: com `<form action>`, o
 * React limpa os campos depois de QUALQUER resposta, e uma recusa apagaria o que a
 * pessoa digitou. O `action` fica pro envio feito antes da hidratação, que o React guarda
 * e repete por ele (só nesse caso o reset ainda vale); depois dela o `onSubmit` assume e
 * o `preventDefault` cancela o `action`.
 */
export function submitKeepingFields(dispatch: (formData: FormData) => void) {
  return {
    action: dispatch,
    onSubmit: (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const formData = new FormData(e.currentTarget);
      // O botão clicado (ex.: intent=clear) não entra no FormData montado à mão.
      const submitter = (e.nativeEvent as SubmitEvent).submitter;
      if (submitter instanceof HTMLButtonElement && submitter.name) {
        formData.set(submitter.name, submitter.value);
      }
      startTransition(() => dispatch(formData));
    },
  };
}

/** O que `useFormAction` põe no `<form>` (pra passar por prop). */
export type FormActionProps = ReturnType<typeof useFormAction>["formProps"];

/**
 * Porta única de `useActionState` pra server action (trava:
 * `__tests__/form-action-coverage.test.ts`). Duas garantias: a action que não responde
 * vira `{ ok: false, error }` em vez de derrubar a tela, e o form (`formProps`) só limpa
 * os campos quando a action dá certo, e só com `resetOnSuccess`.
 */
export function useFormAction<S extends { ok: boolean }, F extends { ok: false } = ActionFailed>(
  serverAction: (prev: S | null, formData: FormData) => Promise<S>,
  {
    hint,
    resetOnSuccess = false,
    onSuccess,
    onFailure = (error) => ({ ok: false, error }) as unknown as F,
  }: {
    // O que fazer quando não dá pra saber se o pedido chegou (ver `guardAction`).
    hint?: string;
    resetOnSuccess?: boolean;
    onSuccess?: () => void;
    // Falha com mais do que a mensagem (ex.: de qual registro ela é).
    onFailure?: (error: string, formData: FormData) => F;
  } = {},
) {
  const formRef = useRef<HTMLFormElement>(null);
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;

  const [state, dispatch, pending] = useActionState<S | F | null, FormData>(
    // O servidor não usa o estado anterior: mandar `null` evita subir a resposta velha.
    (_prev, formData) =>
      guardAction(() => serverAction(null, formData), {
        hint,
        onFailure: (error) => onFailure(error, formData),
      }),
    null,
  );

  useEffect(() => {
    if (!state?.ok) return;
    if (resetOnSuccess) formRef.current?.reset();
    onSuccessRef.current?.();
  }, [state, resetOnSuccess]);

  return {
    state,
    pending,
    dispatch,
    formProps: { ref: formRef, ...submitKeepingFields(dispatch) },
  };
}
