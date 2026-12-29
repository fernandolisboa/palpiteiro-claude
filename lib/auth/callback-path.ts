/**
 * Pra onde voltar depois do login (#689). O middleware manda a página pedida em
 * `/signin?callbackUrl=…`; aqui ela vira um caminho interno seguro.
 *
 * Módulo puro (sem DB nem `next/headers`): roda no Server Component e nas actions.
 */

export const APP_HOME_PATH = "/jogos";
export const SIGN_IN_PATH = "/signin";

// Só pra resolver caminho relativo; nunca aparece no resultado.
const PARSE_BASE = "http://localhost";

/**
 * Caminho interno a partir do `callbackUrl` (vem da URL, de um campo oculto ou do cookie
 * do Auth.js, então é sempre entrada não confiável). A ORIGEM é descartada, só
 * caminho + query sobrevivem: `https://evil.com/x` vira `/x`, nunca um redirect externo.
 *
 * Cai em `/jogos`: valor ausente/inválido, esquema que não é http(s), `//…` (seria lido
 * como outro host), a raiz (a landing), o próprio `/signin` (loop) e `/api/…`.
 */
export function safeCallbackPath(raw: unknown): string {
  const value: unknown = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string" || !value) return APP_HOME_PATH;
  let url: URL;
  try {
    url = new URL(value, PARSE_BASE);
  } catch {
    return APP_HOME_PATH;
  }
  const { protocol, pathname } = url;
  // O Next redireciona `/signin/` pra `/signin`: comparar sem a barra final evita o loop.
  const route = pathname.replace(/\/+$/, "") || "/";
  if (protocol !== "http:" && protocol !== "https:") return APP_HOME_PATH;
  if (
    route === "/" ||
    pathname.startsWith("//") ||
    route === "/api" ||
    route.startsWith("/api/") ||
    route === SIGN_IN_PATH
  ) {
    return APP_HOME_PATH;
  }
  return `${pathname}${url.search}`;
}

function hrefWithCallback(params: URLSearchParams, callbackPath: string): string {
  if (callbackPath !== APP_HOME_PATH) params.set("callbackUrl", callbackPath);
  const query = params.toString();
  return query ? `${SIGN_IN_PATH}?${query}` : SIGN_IN_PATH;
}

/** URL do /signin preservando a página pedida (omitida quando é a home). */
export function signInHref(callbackPath: string): string {
  return hrefWithCallback(new URLSearchParams(), callbackPath);
}

/**
 * URL do aviso "link enviado". `type=email` é o que o próprio Auth.js acrescenta quando
 * passa pelo `pages.verifyRequest`, então o /signin reconhece os dois caminhos.
 */
export function linkSentHref(callbackPath: string): string {
  return hrefWithCallback(new URLSearchParams({ type: "email" }), callbackPath);
}
