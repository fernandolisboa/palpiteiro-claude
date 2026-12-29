"use client";

import { startTransition, useEffect } from "react";

import { serverReachable } from "@/lib/client/server-reachable";
import { notePrefetchCacheCleared, shouldRevalidate } from "@/lib/nav/router-cache";
import { useOptionalRouter } from "@/lib/nav/use-optional-router";

/**
 * Lado do navegador do `RevisitRefresh`: página reaberta do cache com idade (ou de
 * volta à aba depois de um tempo) → `router.refresh()` numa transição. A tela fica como
 * está até o servidor responder e só as partes que mudaram trocam; estado local
 * (formulário digitado, aba aberta) é preservado. Sem resposta do servidor não relê (ver
 * `serverReachable`): tenta de novo quando a rede volta ou a aba reabre.
 */
export function RevisitRefreshClient({
  renderId,
  maxAgeMs,
}: {
  renderId: string;
  maxAgeMs: number;
}) {
  const router = useOptionalRouter();

  useEffect(() => {
    if (!router) return;
    const url = window.location.pathname + window.location.search;
    let mounted = true;
    let probing = false;
    const revalidate = async () => {
      if (probing || !shouldRevalidate(renderId, maxAgeMs, Date.now(), url)) return;
      probing = true;
      const reachable = await serverReachable();
      probing = false;
      // Saiu da página enquanto perguntava: o refresh releria a outra.
      if (!mounted || !reachable) return;
      // O refresh limpa o cache do roteador inteiro, buscas por intenção incluídas.
      notePrefetchCacheCleared();
      startTransition(() => router.refresh());
    };
    void revalidate();
    const onVisible = () => {
      if (document.visibilityState === "visible") void revalidate();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      mounted = false;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [renderId, maxAgeMs, router]);

  return null;
}
