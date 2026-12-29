import { upsertMatchesFromProvider } from "@/lib/db/queries/matches";
import { getActiveLeagues } from "@/lib/db/queries/league-settings";
import { extractDbCause } from "@/lib/db/pg-error";
import { getSportsDataProvider } from "@/lib/providers/sports-data";
import type { SupportedLeague } from "@/lib/providers/sports-data/leagues";
import type { NormalizedFixture } from "@/lib/providers/sports-data/types";
import {
  invalidateAnalyzedKickoffs,
  refreshAnalyzedKickoffs,
} from "@/lib/sync/analyzed-kickoffs";
import { acquireSyncLock, releaseSyncLock } from "@/lib/sync/lock";
import { reconcileRescheduledFixtures } from "@/lib/sync/rescheduled-fixtures";

// TTL do lock durável. DELIBERADAMENTE > a cadência do cron (a cada 6h — ver
// vercel.json / app/api/cron/sync-fixtures). Mantendo o TTL ≥ intervalo do cron,
// o lock fica continuamente segurado ENTRE as rodadas do cron: cada rodada
// `force`-refresca o lock (e o `force` bypassa qualquer lock — então um TTL
// longo nunca causa deadlock), e o trigger `after()` da home vira um no-op
// rápido, exceto num DB/KV genuinamente fresco. 7h cobre o gap de 6h com folga.
const SYNC_LOCK_TTL_MS = 7 * 60 * 60 * 1000; // 7h

// Nenhuma liga entrou: tenta de novo logo, mas não a cada visita à lista de jogos (o
// `after()` da home ocuparia a fila do provedor de reserva junto com as análises).
const FAILED_SYNC_LOCK_TTL_MS = 10 * 60 * 1000;

// O erro do Drizzle traz o SQL e todos os parâmetros (~150 KB por liga).
const MAX_ERROR_CHARS = 300;

/**
 * Sync das fixtures das ligas ativas (`league_settings`, lidas no início do run —
 * ADR 0050; `opts.leagues` injeta a lista em teste). Para cada liga ativa
 * busca a competição+temporada INTEIRA numa única chamada de provider
 * (getFixturesBySeason) em vez de iterar dia-a-dia. Idempotente (upsert por
 * composite key). Deduplicado por um lock DURÁVEL em KV (`lib/sync/lock.ts`,
 * `SET NX EX`; fail-open pra in-memory quando o KV não está configurado):
 *
 *   - Adquire o lock ANTES de disparar o fetch externo (evita stampede com
 *     requests concorrentes — agora também entre instâncias serverless, já que
 *     o lock vive no KV e não mais por-processo).
 *   - Se o lock não é adquirido (outro já segura) retorna cedo (no-op).
 *   - `force: true` (usado pelo cron) bypassa o lock e sempre roda, refrescando
 *     o TTL.
 *   - Erro ao ler as ligas libera o lock pra retry imediato; nenhuma liga
 *     sincronizada o encurta (FAILED_SYNC_LOCK_TTL_MS). Falha de parte das ligas
 *     mantém o lock: a próxima rodada do cron cobre.
 *
 * Devolve o resultado por liga, ou `null` quando o lock não foi adquirido.
 *
 * NÃO toca em odds. Odds são fetchadas sob demanda em /match/[id] via
 * ensureOddsSnapshotsFresh.
 */
export async function ensureUpcomingFixturesSynced(
  opts: { force?: boolean; leagues?: readonly SupportedLeague[] } = {}
): Promise<LeagueSyncResult[] | null> {
  const acquired = await acquireSyncLock({
    force: opts.force,
    ttlMs: SYNC_LOCK_TTL_MS,
  });
  if (!acquired) return null;

  try {
    return await syncFixturesForLeagues(
      opts.leagues ?? (await getActiveLeagues())
    );
  } catch (err) {
    if (err instanceof FixtureSyncFailedError) {
      await acquireSyncLock({ force: true, ttlMs: FAILED_SYNC_LOCK_TTL_MS });
    } else {
      await releaseSyncLock();
    }
    throw err;
  }
}

export type LeagueSyncResult =
  | { league: SupportedLeague; status: "synced"; fixtures: number }
  | {
      league: SupportedLeague;
      status: "failed";
      stage: "fetch" | "write";
      message: string;
    };

/** Nenhuma liga entrou: provedores ou banco fora. Quem chama trata como sync que falhou. */
export class FixtureSyncFailedError extends Error {
  readonly results: readonly LeagueSyncResult[];
  constructor(results: readonly LeagueSyncResult[]) {
    super(
      `no league synced: ${results
        .map((r) => `${r.league} (${r.status === "failed" ? r.message : r.status})`)
        .join("; ")}`,
    );
    this.name = "FixtureSyncFailedError";
    this.results = results;
  }
}

/**
 * O fetch + upsert em si, sem o lock. Exportado pro toggle do /admin/leagues: ao
 * ligar uma liga, as fixtures dela entram na hora em vez de esperar até 6h pelo cron
 * (a final da Sul-Americana estaria encerrada antes). Não mexe no lock global de
 * propósito, pra não adiar o sync das outras ligas.
 *
 * Cada liga é gravada assim que a temporada dela chega: função cortada pelo limite de
 * tempo (fila do throttle com muitas ligas, provedor lento) perde só as que faltavam.
 * As gravações vão uma por vez. Falha de uma liga não segura as outras e volta no
 * resultado; se NENHUMA entrar, lança FixtureSyncFailedError.
 */
export async function syncFixturesForLeagues(
  leagues: readonly SupportedLeague[]
): Promise<LeagueSyncResult[]> {
  const provider = getSportsDataProvider();

  const fail = (
    league: SupportedLeague,
    stage: "fetch" | "write",
    err: unknown
  ): LeagueSyncResult => {
    // `extractDbCause`: na gravação, o motivo real está no `cause` do Drizzle.
    const message = extractDbCause(err).message.slice(0, MAX_ERROR_CHARS);
    console.error(
      JSON.stringify({
        scope: "sync-upcoming-fixtures",
        error: stage === "fetch" ? "provider_call_failed" : "write_failed",
        league,
        message,
      })
    );
    return { league, status: "failed", stage, message };
  };

  // Índice do portão dos crons frequentes (#680, ADR 0074): o carimbo cai ANTES de
  // qualquer kickoff mudar e volta no rebuild do fim. Sync que morre no meio deixa o
  // portão em `null` (crons no caminho antigo), nunca com kickoff velho.
  let invalidated: Promise<void> | undefined;
  let writes: Promise<unknown> = Promise.resolve();
  const write = (fixtures: NormalizedFixture[]): Promise<void> => {
    const turn = writes.then(async () => {
      await (invalidated ??= invalidateAnalyzedKickoffs());
      await persistLeagueFixtures(fixtures);
    });
    writes = turn.catch(() => undefined);
    return turn;
  };

  const results = await Promise.all(
    leagues.map(async (league): Promise<LeagueSyncResult> => {
      let fixtures: NormalizedFixture[];
      try {
        fixtures = await provider.getFixturesBySeason(league);
      } catch (err) {
        return fail(league, "fetch", err);
      }
      try {
        await write(fixtures);
      } catch (err) {
        return fail(league, "write", err);
      }
      return { league, status: "synced", fixtures: fixtures.length };
    })
  );

  if (results.length > 0 && results.every((r) => r.status === "failed")) {
    throw new FixtureSyncFailedError(results);
  }
  if (invalidated) await refreshAnalyzedKickoffs();
  return results;
}

async function persistLeagueFixtures(
  fixtures: NormalizedFixture[]
): Promise<void> {
  // Jogo remarcado antes do upsert: a row antiga herda a chave nova em vez de nascer
  // uma segunda. Falha aqui não segura o sync (a próxima rodada replaneja).
  try {
    await reconcileRescheduledFixtures(fixtures);
  } catch (err) {
    console.error(
      JSON.stringify({
        scope: "sync-upcoming-fixtures",
        error: "reschedule_reconcile_failed",
        message: err instanceof Error ? err.message : String(err),
      })
    );
  }
  await upsertMatchesFromProvider(fixtures);
}
