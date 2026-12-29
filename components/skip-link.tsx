/** Id do `<main>` de toda página: o destino do link abaixo. */
export const MAIN_ID = "conteudo";

/** Primeiro Tab de toda página: pula o menu. Invisível até receber o foco. */
export function SkipLink() {
  return (
    <a
      href={`#${MAIN_ID}`}
      className="sr-only rounded-md bg-foreground px-4 py-2 text-body font-medium text-background focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50"
    >
      Pular para o conteúdo
    </a>
  );
}
