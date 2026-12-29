import type { VoidReason } from "@/db/schema";
import {
  markMatchResultAnswered,
  markMatchResultChecked,
} from "@/lib/db/queries/matches";
import {
  getSportsDataProvider,
  SportsDataUnsupportedError,
} from "@/lib/providers/sports-data";
import type {
  FixtureRef,
  NormalizedFixtureEvents,
  SportsDataProvider,
} from "@/lib/providers/sports-data/types";
import { MissingDataError, SettlementError } from "@/lib/settlement/schemas";
import {
  judgeMatch,
  type MatchVerdict,
  type ResultLookup,
} from "@/lib/settlement/void-policy";

// Rodada de liquidação JOGO A JOGO (#690, ADR 0075): busca o resultado, liquida tudo que
// espera aquele jogo, grava, e só então vai pro próximo. Um jogo lento ou com erro não
// segura os que já têm resultado.

const HOUR_MS = 60 * 60 * 1000;

// Jogo recente é consultado em toda rodada; o antigo entra num rodízio.
const FRESH_WINDOW_MS = 72 * HOUR_MS;
const FRESH_BUDGET_MS = 130_000;
const STALE_PER_RUN = 6;
const STALE_BUDGET_MS = 200_000;
const STALE_RECHECK_MS = 20 * HOUR_MS;
// Abaixo do maxDuration da rota (300 s), pra rodada terminar por conta própria.
const RUN_BUDGET_MS = 270_000;
// O throttle do football-data.org pode segurar uma chamada por até um minuto.
const LOOKUP_TIMEOUT_MS = 75_000;

export type PendingMatch = {
  matchId: string;
  league: FixtureRef["league"];
  kickoffAt: Date;
  homeTeam: string;
  awayTeam: string;
  resultCheckedAt: Date | null;
  resultAnsweredAt: Date | null;
};

export type FinalMatch = Extract<MatchVerdict, { state: "final" }> & {
  // Busca os eventos do jogo na primeira vez que alguém precisa. undefined = nenhum
  // provider tem; lança SettlementError se a busca falhou.
  events: () => Promise<NormalizedFixtureEvents | undefined>;
};

export type MatchFacts = FinalMatch | Exclude<MatchVerdict, { state: "final" }>;

export type SettlerSummary<R extends string = string> = {
  considered: number;
  settled: number; // linhas novas gravadas, anuladas incluídas
  alreadySettled: number; // no-op idempotente (conflito no re-run)
  skipped: number; // jogo ainda sem resultado
  errors: number; // provider falhou, dado faltando ou linha inválida
  byResult: Record<R, number>;
};

export type Settler = {
  matches: readonly PendingMatch[];
  settleMatch: (matchId: string, facts: MatchFacts) => Promise<void>;
};

/**
 * Um tipo de coisa que espera resultado (recomendação, palpite, perna de aposta). O
 * chamador diz como calcular, anular e gravar uma linha; o laço, a contagem e o
 * isolamento de erro por linha são iguais pros três.
 */
export function createSettler<
  Row extends PendingMatch,
  R extends string,
  Outcome extends { result: R; voidReason: VoidReason | null },
>(args: {
  scope: string;
  rows: readonly Row[];
  summary: SettlerSummary<R>;
  rowId: (row: Row) => string;
  compute: (row: Row, match: FinalMatch) => Promise<Outcome>;
  voided: (row: Row, reason: VoidReason) => Outcome;
  insert: (row: Row, outcome: Outcome) => Promise<boolean>;
}): Settler {
  const { rows, summary } = args;
  const rowsByMatch = new Map<string, Row[]>();
  for (const row of rows) {
    const list = rowsByMatch.get(row.matchId);
    if (list) list.push(row);
    else rowsByMatch.set(row.matchId, [row]);
  }

  async function outcomeFor(
    row: Row,
    facts: Extract<MatchFacts, { state: "final" | "void" }>,
  ): Promise<Outcome> {
    if (facts.state === "void") return args.voided(row, facts.reason);
    try {
      return await args.compute(row, facts);
    } catch (err) {
      if (
        facts.rowErrorExpired ||
        (err instanceof MissingDataError && facts.missingDataExpired)
      ) {
        return args.voided(row, "no_data");
      }
      throw err;
    }
  }

  return {
    matches: rows,
    async settleMatch(matchId, facts) {
      const pending = rowsByMatch.get(matchId) ?? [];
      if (facts.state === "open") {
        summary.skipped += pending.length;
        return;
      }
      if (facts.state === "failed") {
        summary.errors += pending.length;
        return;
      }
      for (const row of pending) {
        try {
          const outcome = await outcomeFor(row, facts);
          if (!(await args.insert(row, outcome))) {
            summary.alreadySettled += 1;
            continue;
          }
          summary.settled += 1;
          summary.byResult[outcome.result] += 1;
          log(args.scope, "settled", {
            id: args.rowId(row),
            matchId,
            result: outcome.result,
            voidReason: outcome.voidReason,
          });
        } catch (err) {
          summary.errors += 1;
          log(args.scope, "settle_error", {
            id: args.rowId(row),
            matchId,
            message: errorMessage(err),
            context: err instanceof SettlementError ? err.context : undefined,
          });
        }
      }
    },
  };
}

export type RunStats = {
  matches: number;
  checked: number;
  // Ficaram pra próxima rodada: fora do rodízio de hoje ou sem tempo.
  deferred: number;
};

export async function settleByMatch(
  settlers: readonly Settler[],
  opts: { now: Date; clock?: () => number },
): Promise<RunStats> {
  const byId = new Map<string, PendingMatch>();
  for (const settler of settlers) {
    for (const m of settler.matches) if (!byId.has(m.matchId)) byId.set(m.matchId, m);
  }
  const all = [...byId.values()];
  const stats: RunStats = { matches: all.length, checked: 0, deferred: all.length };
  if (all.length === 0) return stats;

  const { now } = opts;
  const clock = opts.clock ?? Date.now;
  const startedAt = clock();
  const elapsed = () => clock() - startedAt;
  const lookups = createLookups(getSportsDataProvider(), () =>
    Math.min(LOOKUP_TIMEOUT_MS, RUN_BUDGET_MS - elapsed()),
  );

  async function settleOne(match: PendingMatch, stale: boolean): Promise<void> {
    try {
      // Antes da consulta: se ela travar a função, o rodízio anda mesmo assim.
      if (stale) await markMatchResultChecked(match.matchId, now);
      const facts = await lookups.factsFor(match, now);
      for (const settler of settlers) {
        await settler.settleMatch(match.matchId, facts);
      }
      if (stale && facts.state !== "failed" && match.resultAnsweredAt === null) {
        await markMatchResultAnswered(match.matchId, now);
      }
    } catch (err) {
      log("settlement", "match_error", {
        matchId: match.matchId,
        message: errorMessage(err),
      });
    }
    stats.checked += 1;
    stats.deferred -= 1;
  }

  const { fresh, stale } = planRun(all, now);
  for (const match of fresh) {
    if (elapsed() >= FRESH_BUDGET_MS) break;
    await settleOne(match, false);
  }
  for (const match of stale) {
    if (elapsed() >= STALE_BUDGET_MS) break;
    await settleOne(match, true);
  }
  return stats;
}

function planRun(
  all: readonly PendingMatch[],
  now: Date,
): { fresh: PendingMatch[]; stale: PendingMatch[] } {
  const isFresh = (m: PendingMatch) =>
    now.getTime() - m.kickoffAt.getTime() < FRESH_WINDOW_MS;
  const checkedAt = (m: PendingMatch) => m.resultCheckedAt?.getTime() ?? 0;
  const newestFirst = (a: PendingMatch, b: PendingMatch) =>
    b.kickoffAt.getTime() - a.kickoffAt.getTime();
  return {
    fresh: all.filter(isFresh).sort(newestFirst),
    stale: all
      .filter(
        (m) => !isFresh(m) && now.getTime() - checkedAt(m) >= STALE_RECHECK_MS,
      )
      .sort((a, b) => checkedAt(a) - checkedAt(b) || newestFirst(a, b))
      .slice(0, STALE_PER_RUN),
  };
}

function createLookups(provider: SportsDataProvider, timeoutMs: () => number) {
  // O provider lista a liga por dia: se a lista falhou, falha pros outros jogos dela.
  const failedDays = new Set<string>();

  async function lookupResult(
    ref: FixtureRef,
    matchId: string,
  ): Promise<ResultLookup> {
    const day = `${ref.league}:${ref.kickoffAt.slice(0, 10)}`;
    if (failedDays.has(day)) return { answered: false };
    try {
      const result = await withTimeout(provider.getFixtureResult(ref), timeoutMs());
      return { answered: true, result };
    } catch (err) {
      failedDays.add(day);
      log("settlement", "provider_error", { matchId, message: errorMessage(err) });
      return { answered: false };
    }
  }

  return {
    async factsFor(match: PendingMatch, now: Date): Promise<MatchFacts> {
      const ref: FixtureRef = {
        league: match.league,
        kickoffAt: match.kickoffAt.toISOString(),
        homeTeam: match.homeTeam,
        awayTeam: match.awayTeam,
      };
      const verdict = judgeMatch({
        lookup: await lookupResult(ref, match.matchId),
        kickoffAt: match.kickoffAt,
        now,
        checkedBefore: match.resultCheckedAt !== null,
        answeredBefore: match.resultAnsweredAt !== null,
      });
      if (verdict.state !== "final") return verdict;

      let events: Promise<NormalizedFixtureEvents | undefined> | undefined;
      return {
        ...verdict,
        events: () =>
          (events ??= withTimeout(provider.getFixtureEvents(ref), timeoutMs()).catch(
            (err: unknown) => {
              if (err instanceof SportsDataUnsupportedError) return undefined;
              log("settlement", "provider_error", {
                matchId: match.matchId,
                method: "getFixtureEvents",
                message: errorMessage(err),
              });
              throw new SettlementError("fixture events lookup failed");
            },
          )),
      };
    },
  };
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`lookup timed out after ${ms}ms`)),
      Math.max(0, ms),
    );
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function log(scope: string, event: string, data: Record<string, unknown>): void {
  console.log(JSON.stringify({ scope, event, ...data }));
}
