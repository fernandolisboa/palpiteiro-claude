"use client";

import * as Sentry from "@sentry/nextjs";
import { RefreshCcw, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";

import "./globals.css";
import { BODY_CLASS } from "@/app/fonts";
import { ThemeProvider } from "@/components/theme-provider";
import { MAIN_ID } from "@/components/skip-link";
import { Button } from "@/components/ui/button";
import { serverReachable } from "@/lib/client/server-reachable";
import { THEME_PROVIDER_PROPS } from "@/lib/theme";

/**
 * Última rede: o erro escapou das telas de erro das rotas (root layout inclusive). Esta
 * tela substitui o documento inteiro, então traz o próprio CSS, fontes e tema. O React
 * a monta no navegador, onde o <script> anti-flash não rodaria: quem aplica o tema é o
 * ThemeProvider.
 */
export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string };
}) {
  const [retrying, setRetrying] = useState(false);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  // Recarrega em vez de `reset()`, que só redesenharia a árvore quebrada. Pergunta antes
  // se há servidor: sem rede, recarregar trocaria esta tela pela do navegador.
  const retry = async () => {
    setRetrying(true);
    if (await serverReachable()) {
      window.location.reload();
      return;
    }
    setOffline(true);
    setRetrying(false);
  };

  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <body className={BODY_CLASS}>
        <title>Algo deu errado · Palpiteiro</title>
        <ThemeProvider {...THEME_PROVIDER_PROPS}>
          <main id={MAIN_ID} tabIndex={-1} className="outline-none mx-auto flex min-h-screen max-w-narrow flex-col items-center justify-center gap-4 bg-background px-6 text-center text-foreground">
            <TriangleAlert className="size-9 text-warn-fg" strokeWidth={1.25} />
            <h1 className="text-display-sm font-medium tracking-tight">
              Algo deu errado
            </h1>
            <p className="text-body text-muted-foreground" role="status">
              {offline
                ? "Ainda sem conexão com o servidor. Confira a internet e tente de novo."
                : "A página não abriu por um erro nosso. Tente de novo em instantes."}
            </p>
            {error.digest && (
              <code className="font-mono text-meta text-muted-foreground">
                código · {error.digest}
              </code>
            )}
            <div className="flex items-center gap-2 pt-2">
              <Button size="sm" onClick={retry} pending={retrying}>
                <RefreshCcw className="size-3.5" />{" "}
                {retrying ? "Tentando…" : "Tentar novamente"}
              </Button>
              <Button asChild size="sm" variant="ghost">
                {/* Navegação do navegador, de propósito: a árvore do app está quebrada. */}
                <a href="/jogos">Ver jogos</a>
              </Button>
            </div>
          </main>
        </ThemeProvider>
      </body>
    </html>
  );
}
