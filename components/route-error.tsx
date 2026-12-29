"use client";

import * as Sentry from "@sentry/nextjs";
import { useRouter } from "next/navigation";
import { ChevronLeft, RefreshCcw, TriangleAlert } from "lucide-react";
import { startTransition, useEffect, useState, useTransition } from "react";

import { IntentLink } from "@/components/intent-link";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { serverReachable } from "@/lib/client/server-reachable";

export type RouteErrorProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

/**
 * Reporta o erro da rota e devolve o "tentar novamente" que funciona: `reset()` sozinho
 * só redesenha a resposta quebrada que já está no navegador. O `router.refresh()` busca
 * a página de novo no servidor, e os dois vão na mesma transição pra a tela de erro só
 * sair quando a resposta nova chega.
 */
export function useRouteError({ error, reset }: RouteErrorProps) {
  const router = useRouter();
  const [retrying, startRetry] = useTransition();
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  const retry = () =>
    startRetry(async () => {
      const reachable = await serverReachable();
      setOffline(!reachable);
      if (!reachable) return;
      startTransition(() => {
        router.refresh();
        reset();
      });
    });

  return {
    retry,
    retrying,
    // Nunca `error.message`: em produção o Next troca por um texto genérico em inglês.
    message: offline
      ? "Ainda sem conexão com o servidor. Confira a internet e tente de novo."
      : "Não conseguimos buscar os dados agora. Tente de novo em instantes.",
  };
}

/** Tela de erro das rotas logadas (`error.tsx`): aviso, código do erro, tentar e voltar. */
export function RouteError({
  error,
  reset,
  title,
  back,
  topBack,
}: RouteErrorProps & {
  title: string;
  back: { href: string; label: string };
  // Volta no topo, nas rotas que têm essa volta na tela normal.
  topBack?: { href: string; label: string };
}) {
  const { retry, retrying, message } = useRouteError({ error, reset });
  return (
    <div className="bg-background text-foreground">
      {topBack && (
        <div className="flex items-center justify-between px-5 pt-5 pb-2">
          <IntentLink
            href={topBack.href}
            className="flex items-center gap-2 rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <ChevronLeft className="size-3.5" />
            <span className="text-body-sm tracking-tight">{topBack.label}</span>
          </IntentLink>
        </div>
      )}
      <div className={`mx-auto w-full max-w-narrow px-5 ${topBack ? "pt-6" : "pt-8"}`}>
        <Callout
          variant="warn"
          icon={<TriangleAlert className="size-4" />}
          title={title}
        >
          <span className="text-body-sm text-muted-foreground tracking-tight" role="status">
            {message}
          </span>
          {error.digest && (
            <code className="font-mono text-meta text-muted-foreground">
              código · {error.digest}
            </code>
          )}
          <div className="flex gap-2 pt-2">
            <Button size="sm" onClick={retry} disabled={retrying}>
              <RefreshCcw className="size-3.5" />{" "}
              {retrying ? "Tentando…" : "Tentar novamente"}
            </Button>
            <Button asChild size="sm" variant="ghost">
              <IntentLink href={back.href}>{back.label}</IntentLink>
            </Button>
          </div>
        </Callout>
      </div>
    </div>
  );
}
