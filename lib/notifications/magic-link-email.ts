import { Resend } from "resend";

import { BRAND_BLUE } from "@/lib/brand/colors";

/**
 * E-mail do link de acesso em português (#689). Substitui o padrão em inglês do provider
 * Resend do Auth.js; chamado pelo `sendVerificationRequest` em `auth.ts`.
 *
 * Mesma estrutura do padrão (título, botão, aviso), com estilo inline porque cliente de
 * e-mail não lê CSS externo.
 */
export function magicLinkEmail(url: string): {
  subject: string;
  html: string;
  text: string;
} {
  // A URL já vem percent-encoded (URLSearchParams); falta só o `&` do atributo HTML.
  const href = url.replaceAll("&", "&amp;");
  const validity = "O link vale por 24 horas e só funciona uma vez.";
  const ignore = "Se você não pediu este e-mail, pode ignorar.";
  return {
    subject: "Seu link para entrar no Palpiteiro",
    text: `Entre no Palpiteiro por este link:\n${url}\n\n${validity}\n${ignore}\n`,
    html: `<!DOCTYPE html>
<html lang="pt-BR">
<body style="margin:0;background:#f9f9f9;font-family:Helvetica,Arial,sans-serif;color:#444;">
  <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="20" style="background:#fff;max-width:600px;margin:20px auto;border-radius:10px;">
    <tr>
      <td align="center" style="font-size:22px;padding-bottom:0;">Entrar no <strong>Palpiteiro</strong></td>
    </tr>
    <tr>
      <td align="center">
        <a href="${href}" target="_blank" style="display:inline-block;background:${BRAND_BLUE};color:#fff;font-size:18px;font-weight:bold;text-decoration:none;padding:12px 24px;border-radius:5px;">Entrar</a>
      </td>
    </tr>
    <tr>
      <td align="center" style="font-size:16px;line-height:22px;padding-top:0;">${validity}<br>${ignore}</td>
    </tr>
  </table>
</body>
</html>`,
  };
}

/**
 * Envia o link. Lança em falha: o Auth.js transforma a exceção em `error=Configuration`,
 * que o `/signin` mostra em português.
 */
export async function sendMagicLinkEmail({
  to,
  url,
  from,
  apiKey,
}: {
  to: string;
  url: string;
  from: string | undefined;
  apiKey: string | undefined;
}): Promise<void> {
  if (!from) throw new Error("RESEND_FROM_EMAIL não configurado");
  // O SDK devolve erro de API RESOLVIDO em `error` (não rejeita).
  const { error } = await new Resend(apiKey).emails.send({
    from,
    to,
    ...magicLinkEmail(url),
  });
  if (error) {
    throw new Error(`resend send failed: ${error.message ?? error.name}`);
  }
}
