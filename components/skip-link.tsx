"use client";

import { focusLanding } from "@/lib/client/focus-keeper";
import { MAIN_ID } from "@/lib/nav/main-id";

/** Primeiro Tab de toda página: pula o menu. Invisível até receber o foco. */
export function SkipLink() {
  return (
    <a
      href={`#${MAIN_ID}`}
      // Sem JS, a âncora já resolve. Com JS, o foco vai junto (o <main> não tem tabindex
      // fixo: teria o foco a cada clique num texto, e o Tab recomeçaria do topo).
      onClick={(e) => {
        const main = document.getElementById(MAIN_ID);
        if (!main) return;
        e.preventDefault();
        focusLanding(main);
        main.scrollIntoView();
      }}
      className="sr-only rounded-md bg-foreground text-body font-medium text-background focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-4 focus:py-2"
    >
      Pular para o conteúdo
    </a>
  );
}
