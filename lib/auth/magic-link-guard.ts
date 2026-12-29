import { clientIp, ipBucketKey } from "@/lib/auth/client-ip";
import {
  checkMagicLinkGlobalRateLimit,
  checkMagicLinkIpRateLimit,
  checkMagicLinkRateLimit,
} from "@/lib/auth/magic-link-rate-limit";

type HeaderReader = Parameters<typeof clientIp>[0];

/**
 * Tetos de envio do magic link (cost-safety, ADR 0023 §3, report 01 achado #1, #435/#469).
 * O único caminho que dispara o Resend é a server action `sendMagicLink`; o POST cru do
 * Auth.js em `/api/auth/signin/resend` é fechado no route handler (#689).
 *
 * Ordem: por origem (IPv4 ou /64) → por caixa de entrada → global POR ÚLTIMO, pra um script
 * barrado por IP/e-mail não gastar o orçamento global. Sem IP válido (dev) → pula o teto por
 * IP. Retorna `true` quando o envio pode seguir.
 */
export async function isMagicLinkSendAllowed(
  email: string,
  headers: HeaderReader,
): Promise<boolean> {
  const rawIp = clientIp(headers);
  const ipBucket = rawIp ? ipBucketKey(rawIp) : null;
  if (ipBucket && !(await checkMagicLinkIpRateLimit(ipBucket))) return false;
  if (!(await checkMagicLinkRateLimit(inboxKey(email)))) return false;
  return checkMagicLinkGlobalRateLimit();
}

// A mesma gramática do `<input type="email">` (HTML spec), já em minúsculas e exigindo
// ponto no domínio. Fecha o que o Auth.js conserta por baixo: ele corta o domínio na
// primeira vírgula, então `a@x.com,1` e `a@x.com,2` iam pra MESMA caixa com chaves de
// teto diferentes (#689).
const EMAIL =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const MAX_EMAIL_LENGTH = 254;

/** Normaliza o e-mail do form (trim + lowercase); `""` quando ausente ou malformado. */
export function normalizeMagicLinkEmail(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const email = raw.trim().toLowerCase();
  return email.length <= MAX_EMAIL_LENGTH && EMAIL.test(email) ? email : "";
}

const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

/**
 * Chave do teto por CAIXA DE ENTRADA, não por grafia: `vitima+1@x.com` e `vitima+2@x.com`
 * caem na mesma caixa, e o Gmail ainda ignora os pontos. Serve só pra contar; o envio e a
 * conta seguem usando o e-mail digitado.
 */
export function inboxKey(email: string): string {
  const at = email.lastIndexOf("@");
  const domain = email.slice(at + 1);
  // `+tag@x.com` não tem nada antes do `+`: mantém o local inteiro.
  const local = email.slice(0, at).replace(/(?<=.)\+.*$/, "");
  return GMAIL_DOMAINS.has(domain)
    ? `${local.replaceAll(".", "")}@gmail.com`
    : `${local}@${domain}`;
}
