import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { MAIN_ID } from "@/components/skip-link";
import { Wordmark } from "@/components/wordmark";
import { safeCallbackPath, signInHref } from "@/lib/auth/callback-path";

import { signInErrorMessage } from "./error-message";
import { LinkSent } from "./link-sent";
import { SignInMethods } from "./sign-in-methods";

// Fora do índice (#441): a página só serve pra entrar. O robots.txt NÃO a bloqueia
// (#666): o Google precisa rastrear a página pra ler este noindex.
export const metadata: Metadata = {
  title: "Entrar",
  robots: { index: false },
};

type SearchParams = {
  error?: string;
  callbackUrl?: string | string[];
  type?: string;
};

type PageProps = { searchParams: Promise<SearchParams> };

/**
 * Página pedida antes do login. Quando é o Auth.js que devolve o usuário pra cá (link
 * enviado, link vencido, Google cancelado), a query vem sem o `callbackUrl`; a tentativa
 * que acabou de acontecer o deixou no cookie dele. Só nesses casos: numa visita comum o
 * cookie pode ser de um login antigo.
 */
async function requestedPath({ callbackUrl, error, type }: SearchParams) {
  if (callbackUrl || !(error || type)) return safeCallbackPath(callbackUrl);
  const jar = await cookies();
  return safeCallbackPath(
    (
      jar.get("__Secure-authjs.callback-url") ?? jar.get("authjs.callback-url")
    )?.value,
  );
}

export default async function SignInPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const callbackPath = await requestedPath(params);

  const session = await auth();
  if (session?.user) redirect(callbackPath);

  const errorMessage = signInErrorMessage(params.error);
  // Da action (`linkSentHref`) ou do `pages.verifyRequest` do Auth.js.
  const linkSent = !errorMessage && params.type === "email";

  return (
    <main
      id={MAIN_ID}
      tabIndex={-1}
      className="flex min-h-screen items-center justify-center bg-background px-5 text-foreground outline-none"
    >
      {/* data-page-width: o rodapé global segue esta coluna (ADR 0059, globals.css). */}
      <div className="flex w-full max-w-form flex-col gap-6" data-page-width="form">
        <div className="flex flex-col gap-1.5">
          <Wordmark />
          {!linkSent && <h1 className="sr-only">Entrar no Palpiteiro</h1>}
          {!linkSent && (
            <p className="text-body text-muted-foreground tracking-tight">
              Entre com sua conta Google, com uma passkey ou com um link por
              e-mail.
            </p>
          )}
        </div>

        {/* O checkbox obrigatório 18+ e o gating dos 3 métodos vivem no wrapper
            CLIENT (#282). A leitura de searchParams e o mapeamento de erro PT
            ficam aqui no Server Component; a mensagem já-mapeada desce como prop. */}
        {linkSent ? (
          <LinkSent retryHref={signInHref(callbackPath)} />
        ) : (
          <SignInMethods
            errorMessage={errorMessage}
            callbackPath={callbackPath}
          />
        )}
      </div>
    </main>
  );
}
