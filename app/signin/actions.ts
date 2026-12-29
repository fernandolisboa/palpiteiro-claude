"use server";

import * as Sentry from "@sentry/nextjs";
import { AuthError } from "next-auth";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { signIn } from "@/auth";
import { linkSentHref, safeCallbackPath } from "@/lib/auth/callback-path";
import {
  isMagicLinkSendAllowed,
  normalizeMagicLinkEmail,
} from "@/lib/auth/magic-link-guard";

import { signInErrorMessage } from "./error-message";

// Server actions extraídas do Server Component do /signin (#282): viraram um
// módulo "use server" próprio pra serem importáveis pelo wrapper CLIENT que
// detém o checkbox obrigatório 18+ — o checkbox destrava (disabled) os botões,
// mas a ação em si segue server-side.

// Em erro elas DEVOLVEM a mensagem em vez de redirecionar pro /signin?error=… (#689): o
// redirect remontava o form e apagava o e-mail digitado e o checkbox. O `?error=` segue
// existindo só pro que volta de fora (link vencido, Google cancelado).

/** Mensagem de erro já em português, ou null antes da primeira tentativa. */
export type SignInState = string | null;

/**
 * Inicia o login. Chamado em processo, o `signIn` do Auth.js LANÇA os erros dele (ex.:
 * `AccessDenied` pra e-mail bloqueado) em vez de redirecionar; solta, a exceção derruba a
 * tela inteira (#689). Já uma falha comum (Resend fora do ar) volta como URL com
 * `?error=Configuration`.
 */
async function startSignIn(
  provider: "resend" | "google",
  options: { redirectTo: string; email?: string },
): Promise<{ url: string } | { error: string }> {
  try {
    const url: string = await signIn(provider, { ...options, redirect: false });
    const params = new URL(url).searchParams;
    const error = params.get("error");
    // Sem `type=email` o link NÃO saiu: num erro de configuração o Auth.js responde sem
    // destino e o `signIn` devolve a própria URL de envio, sem `error`.
    if (error || (provider === "resend" && params.get("type") !== "email")) {
      const code = error ?? "Configuration";
      Sentry.captureMessage(`sign-in (${provider}) failed: ${code}`, "error");
      return { error: code };
    }
    return { url };
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    // Bloqueio é esperado; o resto (ex.: AdapterError, banco fora) é falha nossa e, como
    // não sobe mais, precisa ser reportado aqui.
    if (error.type !== "AccessDenied") Sentry.captureException(error);
    return { error: error.type };
  }
}

export async function sendMagicLink(
  _prev: SignInState,
  formData: FormData,
): Promise<SignInState> {
  const callbackPath = safeCallbackPath(formData.get("callbackUrl"));
  const email = normalizeMagicLinkEmail(formData.get("email"));
  if (!email) return signInErrorMessage("InvalidEmail");
  // Cost-safety (ADR 0023 §3, #257): com o cadastro aberto, rate-limita o envio
  // ANTES do Resend — cada link é um e-mail pago e 4xx do Resend não é free de
  // quota. Estourou → NUNCA chega a signIn("resend") → nenhum e-mail.
  // Os tetos (IP/64, caixa de entrada, global) moram em `isMagicLinkSendAllowed`.
  let allowed: boolean;
  try {
    allowed = await isMagicLinkSendAllowed(email, await headers());
  } catch (error) {
    // KV fora do ar: não envia (sem teto não há guarda de custo), mas não derruba a tela.
    Sentry.captureException(error);
    return signInErrorMessage("Configuration");
  }
  if (!allowed) return signInErrorMessage("RateLimited");
  // E-mail bloqueado → AccessDenied: o callback signIn roda ANTES do envio, então
  // nenhum e-mail/token é gerado.
  const result = await startSignIn("resend", {
    email,
    redirectTo: callbackPath,
  });
  if ("error" in result) return signInErrorMessage(result.error);
  redirect(linkSentHref(callbackPath));
}

export async function signInWithGoogle(
  _prev: SignInState,
  formData: FormData,
): Promise<SignInState> {
  // OAuth Google (método primário — ADR 0023): redireciona pro consent do Google; na
  // volta o callback signIn aplica o mesmo gate do magic link.
  const result = await startSignIn("google", {
    redirectTo: safeCallbackPath(formData.get("callbackUrl")),
  });
  if ("error" in result) return signInErrorMessage(result.error);
  redirect(result.url);
}
