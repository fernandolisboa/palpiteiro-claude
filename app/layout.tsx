import type { Metadata } from "next";
import "./globals.css";
import { BODY_CLASS } from "@/app/fonts";
import { FocusKeeper } from "@/components/focus-keeper";
import { SiteFooter } from "@/components/site-footer";
import { SkipLink } from "@/components/skip-link";
import { ThemeProvider } from "@/components/theme-provider";
import { ThemeScript } from "@/components/theme-script";
import { TimezoneSync } from "@/components/timezone-sync";
import { THEME_PROVIDER_PROPS } from "@/lib/theme";
import { VersionChecker } from "@/components/version-checker";

export const metadata: Metadata = {
  metadataBase: new URL("https://palpiteiro.live"),
  // `default` é o título de rotas sem `title` próprio; `template` embrulha os que
  // têm (ex.: "Jogos · Palpiteiro"). Landing e /como-funciona usam `absolute` porque
  // a string já carrega a marca (__tests__/public-page-titles.test.ts).
  title: {
    default: "Palpiteiro — palpites de futebol com IA",
    template: "%s · Palpiteiro",
  },
  // Descrição palpite-first e neutra: multi-mercado (não só over/under 2.5) e SEM a frase
  // "Recomendações de aposta" (o posicionamento sancionado é "ferramenta de análise, não é
  // recomendação de aposta"). Esta descrição cascateia como fallback pra rotas sem metadata
  // própria — daí o cuidado regulatório (o segmento /p reafirma sua NEUTRAL_DESCRIPTION por
  // cima; ver app/p/layout.tsx).
  description:
    "Palpiteiro — palpites de futebol com IA, um por jogo, com o racional. Ferramenta de análise; não é casa de apostas.",
  // Defaults de share herdados por rotas sem openGraph/twitter próprios. Rotas que
  // definem o seu (landing, /p) substituem o objeto inteiro (merge raso do Next), o
  // que preserva a NEUTRAL_DESCRIPTION do /p — nenhum campo novo vaza pra lá.
  openGraph: {
    siteName: "Palpiteiro",
    locale: "pt_BR",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <body className={BODY_CLASS}>
        <ThemeScript />
        <ThemeProvider {...THEME_PROVIDER_PROPS}>
          <SkipLink />
          {children}
          <SiteFooter />
        </ThemeProvider>
        <FocusKeeper />
        <TimezoneSync />
        <VersionChecker />
      </body>
    </html>
  );
}
