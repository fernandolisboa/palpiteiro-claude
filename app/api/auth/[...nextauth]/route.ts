import type { NextRequest } from "next/server";

import { handlers } from "@/auth";

export const { GET } = handlers;

/**
 * O envio de magic link pelo endpoint cru do Auth.js fica FECHADO (#689). O app só envia
 * pela action `sendMagicLink`, que chama o Auth.js em processo, sem passar por aqui. Este
 * POST só servia pra script: `/api/` fica fora do middleware, e guardá-lo exigia reler o
 * corpo exatamente como o Auth.js lê (campo repetido, content-type, vírgula no domínio),
 * com cada diferença virando um jeito de pular o teto por e-mail.
 */
function isMagicLinkSend(pathname: string): boolean {
  // Segmentos, como o Auth.js faz: ele ignora barras repetidas.
  const [provider, action] = pathname.split("/").filter(Boolean).reverse();
  return action === "signin" && provider === "resend";
}

export async function POST(req: NextRequest) {
  if (isMagicLinkSend(req.nextUrl.pathname)) {
    return new Response(null, { status: 404 });
  }
  return handlers.POST(req);
}
