import { NextResponse } from "next/server";

import { isAuthorizedCron } from "@/lib/auth/cron-auth";
import { ensureUpcomingFixturesSynced } from "@/lib/sync/sync-upcoming-fixtures";

// Vercel Cron hits this endpoint (GET) every 6h (see vercel.json) and sends
// `Authorization: Bearer <CRON_SECRET>` automatically. The route fails closed
// (401 when the secret is unset or mismatched), mirroring spend-alert.
//
// `force: true` bypasses the durable KV lock and re-runs the provider fetch,
// refreshing the lock's TTL so the home's `after()` trigger stays a no-op
// between runs. The season fetches queue on the provider throttle (8/min on
// API-Football, 9/min on football-data.org), so with many leagues on a run passes
// 60s: maxDuration is the plan's ceiling, and each league is saved as it arrives.
// Only this cron route eats that latency; user routes never await the sync.
//
// `ok` is true only when every league synced. A partial failure answers 200 with
// `ok: false` and the result per league (the cups fail on every run while the
// API-Football plan is expired); when no league synced the answer is 500.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request): Promise<Response> {
  if (!isAuthorizedCron(request, "sync_fixtures")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const leagues = (await ensureUpcomingFixturesSynced({ force: true })) ?? [];
    const ok = leagues.every((l) => l.status === "synced");
    console.log(
      JSON.stringify({ scope: "sync_fixtures", event: "run_complete", ok, leagues }),
    );
    return NextResponse.json({ ok, leagues });
  } catch (err) {
    console.error(
      JSON.stringify({
        scope: "sync_fixtures",
        event: "cron_failed",
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    return NextResponse.json(
      { ok: false, error: "sync_fixtures_failed" },
      { status: 500 },
    );
  }
}
