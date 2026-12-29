import { NextResponse } from "next/server";

import { isAuthorizedCron } from "@/lib/auth/cron-auth";
import { runSettlement } from "@/lib/settlement/run";

// Vercel Cron bate aqui (GET) algumas vezes por dia, nos horários em que as rodadas
// terminam (vercel.json, ADR 0075). A liquidação precisa de um gatilho HTTP que o
// agendador consiga chamar.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// O football-data.org só aceita ~9 consultas por minuto; a rodada para sozinha antes
// disto (lib/settlement/by-match.ts) e o resto fica pra próxima.
export const maxDuration = 300;

export async function GET(request: Request): Promise<Response> {
  // Vercel Cron sends `Authorization: Bearer <CRON_SECRET>` automatically. Fail
  // closed: if the secret isn't configured or the header mismatches, reject like
  // any other unauthorized caller (401, generic body) — don't leak config state
  // or return a 5xx that the scheduler would retry. The real reason is logged.
  if (!isAuthorizedCron(request, "settlement")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await runSettlement();
    // 500 se um tipo nem carregou, pra aparecer como falha no painel da Vercel. O que
    // carregou já foi gravado, jogo a jogo.
    return NextResponse.json(result, { status: result.ok ? 200 : 500 });
  } catch (err) {
    console.error(
      JSON.stringify({
        scope: "settlement",
        event: "cron_failed",
        message: err instanceof Error ? err.message : String(err),
      })
    );
    return NextResponse.json(
      { ok: false, error: "settlement_failed" },
      { status: 500 }
    );
  }
}
