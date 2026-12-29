import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import {
  aiCalls,
  matches,
  palpiteOutcomes,
  palpiteSets,
  palpites,
  type VoidReason,
} from "@/db/schema";
import {
  SETTLEABLE_PALPITE_TYPES,
  type SettleablePalpiteType,
} from "@/lib/ai/palpites/settleable";
import { db } from "@/lib/db";
import {
  SETTLEMENT_MIN_ELAPSED_MS,
  type DbAiCall,
  type DbMatch,
} from "@/lib/db/queries/predictions";
import { CARDS_COVERED_LEAGUES } from "@/lib/settlement/cards-coverage";

export type DbPalpiteSet = typeof palpiteSets.$inferSelect;
export type DbPalpite = typeof palpites.$inferSelect;
export type DbPalpiteOutcome = typeof palpiteOutcomes.$inferSelect;

/**
 * Lê UMA linha de `palpites` por id (ou null). Usada pelo override admin (#394) como
 * guard de existência ANTES do upsert do outcome — sem isso um palpiteId inexistente
 * estouraria a FK de palpite_outcomes como exceção não-tratada (em vez do contrato
 * {ok:false}), divergindo do override de predição.
 */
export async function getPalpiteById(
  palpiteId: string,
): Promise<DbPalpite | null> {
  const [row] = await db
    .select()
    .from(palpites)
    .where(eq(palpites.id, palpiteId))
    .limit(1);
  return row ?? null;
}

export type PalpiteSetWithLines = {
  palpiteSet: DbPalpiteSet;
  // Nullable: aiCallId é NULLABLE em palpite_sets (divergência deliberada vs
  // predictions.aiCallId notNull — o log do ai_call da síntese (#353) pode falhar e
  // ainda produzir um set válido). LEFT join → null quando não há ai_call. A UI trata.
  // Só o custo: os payloads jsonb (prompt + resposta) não são lidos por nenhuma view e
  // pesavam em cada render da página do jogo.
  aiCall: Pick<DbAiCall, "costUsd"> | null;
  // Linhas do set + outcome estreito. `outcome` é null quando a linha não é
  // settleable (red_card/corners) OU ainda não foi liquidada. `void` (ADR 0075) leva o
  // motivo; `push` nunca alcança palpite.
  palpites: (DbPalpite & { outcome: PalpiteLineOutcome | null })[];
};

export type PalpiteLineOutcome = {
  result: "won" | "lost" | "void";
  voidReason: VoidReason | null;
};

// Linhas + outcome de TODOS os sets numa query BATCHEADA (inArray) — evita N+1
// (uma 2ª query independente do tamanho do histórico). SEAM nomeado extraído de
// getPalpiteSetsForMatch (#372): SQL/ordenação byte-idêntica ao inline anterior —
// pura legibilidade + costura pra um futuro Suspense, sem mudança de comportamento.
// `[]` em entrada vazia (o caller já guarda emptiness antes de chamar, mas a guarda
// torna o helper seguro isolado). orderBy(asc(palpiteSetId), asc(createdAt),
// asc(id)): palpiteSetId agrupa cada set num bloco contíguo; createdAt+id dão ordem
// canônica e determinística DENTRO do bloco. O outcome vem do LEFT join (null em
// settleable=false ou ainda-pendente).
async function getPalpiteLinesForSetIds(
  setIds: string[],
): Promise<PalpiteSetWithLines["palpites"]> {
  if (setIds.length === 0) return [];
  const rows = await db
    .select({
      palpite: palpites,
      result: palpiteOutcomes.result,
      voidReason: palpiteOutcomes.voidReason,
    })
    .from(palpites)
    .leftJoin(palpiteOutcomes, eq(palpiteOutcomes.palpiteId, palpites.id))
    .where(inArray(palpites.palpiteSetId, setIds))
    .orderBy(
      asc(palpites.palpiteSetId),
      asc(palpites.createdAt),
      asc(palpites.id)
    );
  // O enum do banco é amplo (tem push); palpite só emite won/lost/void. Narrow em
  // runtime, não cast: qualquer outra coisa (inclusive null) é linha sem outcome.
  return rows.map(({ palpite, result, voidReason }) => ({
    ...palpite,
    outcome:
      result === "won" || result === "lost" || result === "void"
        ? { result, voidReason }
        : null,
  }));
}

/**
 * Histórico COMPLETO de palpite_sets de um jogo para um usuário, mais recente
 * primeiro — espelha getPredictionHistoryForMatch (lib/db/queries/predictions.ts):
 * escopo por (matchId AND userId) (nunca vaza palpites de outro usuário), ordem
 * newest-first DETERMINÍSTICA via tiebreak desc(id) (a lista inteira é renderizada
 * agora, então um empate de createdAt não pode reordenar entre requests), SEM
 * limit, e as linhas BATCHEADAS via inArray (sem N+1, uma 2ª query independente do
 * tamanho do histórico).
 *
 * Retorna SEMPRE `[]` quando vazio (nunca null). Consumida pela UI (painel interim /
 * HERO do #351).
 */
export async function getPalpiteSetsForMatch(
  matchId: string,
  userId: string
): Promise<PalpiteSetWithLines[]> {
  // Query 1: sets + aiCall. LEFT join — aiCallId nullable → aiCall pode ser null.
  const sets = await db
    .select({ palpiteSet: palpiteSets, aiCall: { costUsd: aiCalls.costUsd } })
    .from(palpiteSets)
    .leftJoin(aiCalls, eq(palpiteSets.aiCallId, aiCalls.id))
    .where(
      and(eq(palpiteSets.matchId, matchId), eq(palpiteSets.userId, userId))
    )
    .orderBy(desc(palpiteSets.createdAt), desc(palpiteSets.id));
  if (sets.length === 0) return [];

  // Query 2 (batcheada, sem N+1): linhas + outcome de TODOS os sets via helper
  // nomeado getPalpiteLinesForSetIds (#372). Depende dos setIds derivados da Query 1
  // (data dependency real: o inArray é construído a partir dos ids retornados), então
  // NÃO é colapsável num Promise.all([q1,q2]) — a concorrência genuína (com a query de
  // predições) já vive no Promise.all da match page.
  const setIds = sets.map((s) => s.palpiteSet.id);
  const lines = await getPalpiteLinesForSetIds(setIds);

  const linesBySet = new Map<string, PalpiteSetWithLines["palpites"]>();
  for (const line of lines) {
    const list = linesBySet.get(line.palpiteSetId) ?? [];
    list.push(line);
    linesBySet.set(line.palpiteSetId, list);
  }

  return sets.map((s) => ({
    palpiteSet: s.palpiteSet,
    aiCall: s.aiCall,
    palpites: linesBySet.get(s.palpiteSet.id) ?? [],
  }));
}

/**
 * Lê UM palpite_set público por id (ADR 0035 / #384), com o GATE opt-in
 * `shared_at IS NOT NULL` (NULL = privado, nunca resolvível em /p/[id]). Retorna a
 * MESMA forma `PalpiteSetWithLines` (mapper reusado VERBATIM) + a row crua de `matches`
 * (o loader projeta/gateia downstream — o raw DbMatch NUNCA cruza pro cliente).
 *
 * NÃO escopa por userId/matchId (diferente de getPalpiteSetsForMatch): o link público é
 * resolvível por QUALQUER um — a privacidade é o opt-in `shared_at`, não a sessão. A
 * projeção pública (drop de proveniência) acontece no MAPPER (toPalpiteHeadlineViewFromSet),
 * não aqui.
 */
export async function getSharedPalpiteSet(
  setId: string,
): Promise<{ palpiteSetWithLines: PalpiteSetWithLines; match: DbMatch } | null> {
  // Query 1: o set + aiCall (LEFT, nullable) + a row de matches (INNER — todo set tem
  // jogo). GATE: shared_at IS NOT NULL (opt-in). Sem row → null (set inexistente OU privado).
  const [row] = await db
    .select({
      palpiteSet: palpiteSets,
      aiCall: { costUsd: aiCalls.costUsd },
      match: matches,
    })
    .from(palpiteSets)
    .leftJoin(aiCalls, eq(palpiteSets.aiCallId, aiCalls.id))
    .innerJoin(matches, eq(palpiteSets.matchId, matches.id))
    .where(and(eq(palpiteSets.id, setId), isNotNull(palpiteSets.sharedAt)))
    .limit(1);
  if (!row) return null;

  // Query 2 (mesmo helper batcheado): as linhas + outcome do set.
  const lines = await getPalpiteLinesForSetIds([row.palpiteSet.id]);

  return {
    palpiteSetWithLines: {
      palpiteSet: row.palpiteSet,
      aiCall: row.aiCall,
      palpites: lines,
    },
    match: row.match,
  };
}

/**
 * Dono + sharedAt de um set por id (ADR 0035 / #384) — SEM o gate shared_at: a share-action
 * checa ownership ANTES de compartilhar E precisa do sharedAt pra pular re-stamp (skip-not-
 * restamp). Retorna null em set inexistente (a action colapsa 404/403 num erro opaco).
 */
export async function getPalpiteSetOwner(
  setId: string,
): Promise<{ userId: string; sharedAt: Date | null } | null> {
  const [row] = await db
    .select({ userId: palpiteSets.userId, sharedAt: palpiteSets.sharedAt })
    .from(palpiteSets)
    .where(eq(palpiteSets.id, setId))
    .limit(1);
  return row ?? null;
}

/**
 * Carimba `shared_at` de um set (ADR 0035 / #384) — o gesto opt-in de compartilhar — ou o
 * LIMPA (`null`, kill-switch do §3e / #438: o set volta a privado e /p/[id] 404a). As
 * actions (shareSet/unshareSet) garantem ownership ANTES de chamar; aqui é só a escrita.
 */
export async function setPalpiteSetSharedAt(
  setId: string,
  at: Date | null,
): Promise<void> {
  await db
    .update(palpiteSets)
    .set({ sharedAt: at })
    .where(eq(palpiteSets.id, setId));
}

export type PendingPalpiteSettlement = {
  palpiteId: string;
  // O tipo settleable da linha — a regra de settlement faz dispatch por ele (#354).
  // NARROW-not-cast: a query filtra por inArray(SETTLEABLE_PALPITE_TYPES), mas o
  // Drizzle não refina o tipo do resultado a partir do predicado runtime → estreitamos
  // explicitamente no .map (igual ao narrow de outcomeResult em getPalpiteSetsForMatch),
  // jogando fora qualquer row cujo type não esteja no set (defense-in-depth, nunca
  // deve acontecer dado o gate SQL).
  type: SettleablePalpiteType;
  params: DbPalpite["params"];
  matchId: string;
  // O DONO do palpite (#394): a extração web-grounded de cartões loga ai_calls
  // (userId/matchId notNull+restrict) e o cron não tem usuário requisitante → cada
  // extração loga sob o id do dono. Já vem do join de palpiteSets (usado no notExists),
  // só não era selecionado.
  userId: string;
  league: DbMatch["league"];
  kickoffAt: Date;
  homeTeam: string;
  awayTeam: string;
  resultCheckedAt: Date | null;
  resultAnsweredAt: Date | null;
};

const SETTLEABLE_TYPE_SET: ReadonlySet<DbPalpite["type"]> = new Set(
  SETTLEABLE_PALPITE_TYPES,
);

// Type-guard sobre a ROW inteira (não só o campo): estreita `type` do enum largo pro
// subconjunto settleable, e o `.filter` propaga a narrowing pro tipo do array — sem
// cast cru (convenção narrow-not-cast do repo).
function rowHasSettleableType<T extends { type: DbPalpite["type"] }>(
  row: T,
): row is T & { type: SettleablePalpiteType } {
  return SETTLEABLE_TYPE_SET.has(row.type);
}

/**
 * O set de `palpite_sets` da query é o mais novo do seu (matchId, userId, isLive): não
 * existe um set mais novo do MESMO match+user+lado. "Mais novo" = createdAt maior, OU
 * createdAt igual e id maior — espelha EXATAMENTE o desc(createdAt), desc(id) do display,
 * então o mesmo set único vence nos dois caminhos mesmo num empate de instante (writes
 * sequenciais quase nunca empatam, mas o tiebreak determinístico fecha a divergência
 * display↔settlement). #594: o set ao vivo e o de pré-jogo são leituras distintas e AMBOS
 * liquidam — "mais novo" só compete dentro do mesmo lado (isLive). Fonte única da
 * liquidação e da calibração da confiança (#649), pra as duas medirem o mesmo set.
 */
export function isNewestPalpiteSetOfSide(): SQL {
  const newerSet = alias(palpiteSets, "newer_set");
  return notExists(
    db
      .select({ one: newerSet.id })
      .from(newerSet)
      .where(
        and(
          eq(newerSet.matchId, palpiteSets.matchId),
          eq(newerSet.userId, palpiteSets.userId),
          eq(newerSet.isLive, palpiteSets.isLive),
          or(
            gt(newerSet.createdAt, palpiteSets.createdAt),
            and(
              eq(newerSet.createdAt, palpiteSets.createdAt),
              gt(newerSet.id, palpiteSets.id)
            )
          )
        )
      )
  );
}

/**
 * Palpites de placar exato ainda aguardando liquidação: sem palpite_outcomes row
 * E o jogo começou há tempo suficiente pra ter um placar de 90'. Espelha
 * getPendingSettlementPredictions (lib/db/queries/predictions.ts) — mesmo cutoff
 * SETTLEMENT_MIN_ELAPSED_MS (importado, NÃO duplicado), mesmo LEFT-join IS NULL
 * (um palpite já liquidado/overridden tem outcome row → excluído).
 *
 * O filtro `type IN SETTLEABLE_PALPITE_TYPES AND settleable=true` é o GATE que honra
 * "prefer skip over silent wrong settle" (ADR 0028 §3): red_card/corners
 * (settleable=false, FORA da tupla) NUNCA entram no pending set, nunca recebem outcome.
 * Gate duplo (type E settleable) — defense-in-depth contra uma escrita errada. A tupla
 * SETTLEABLE_PALPITE_TYPES é a fonte ÚNICA que dirige este predicado E deriveSettleable
 * (#354) — sem drift.
 *
 * LATEST-ONLY POR LADO (ADR 0030 / #353, blocker #2; #594): cada run do palpite-first
 * grava um `palpite_set` novo (semântica de regen, sets imutáveis newest-first), então
 * um jogo pode ter N sets/usuário. Liquida SÓ o set mais novo de cada lado, pré-jogo
 * (`is_live = false`) e ao vivo (`is_live = true`), por (matchId,userId,isLive):
 * `notExists` de um set mais novo do mesmo (match,user,isLive). Os regens mais velhos de
 * cada lado não liquidam, a menos que tenham sido compartilhados (ADR 0075). O palpite ao vivo NÃO apaga o de
 * pré-jogo: são dois palpites diferentes. Antes do #594 (só pré-jogo) isso era a
 * paridade exata com o HERO, que mostra `sets[0]` (o mais novo de todos); com um set
 * ao vivo, o HERO mostra o ao vivo e o de pré-jogo mais novo liquida sem estar no HERO.
 */
export async function getPendingPalpiteSettlements(
  now: Date = new Date()
): Promise<PendingPalpiteSettlement[]> {
  const cutoff = new Date(now.getTime() - SETTLEMENT_MIN_ELAPSED_MS);
  const rows = await db
    .select({
      palpiteId: palpites.id,
      type: palpites.type,
      params: palpites.params,
      matchId: matches.id,
      userId: palpiteSets.userId,
      league: matches.league,
      kickoffAt: matches.kickoffAt,
      homeTeam: matches.homeTeam,
      awayTeam: matches.awayTeam,
      resultCheckedAt: matches.resultCheckedAt,
      resultAnsweredAt: matches.resultAnsweredAt,
    })
    .from(palpites)
    .innerJoin(palpiteSets, eq(palpites.palpiteSetId, palpiteSets.id))
    .innerJoin(matches, eq(palpiteSets.matchId, matches.id))
    .leftJoin(palpiteOutcomes, eq(palpiteOutcomes.palpiteId, palpites.id))
    .where(
      and(
        inArray(palpites.type, SETTLEABLE_PALPITE_TYPES),
        eq(palpites.settleable, true),
        // Cartões só se conferem em liga com fonte provada (ADR 0033; hoje nenhuma). Fora
        // delas a linha nunca teria resultado, e a tela já diz "só por diversão".
        or(
          ne(palpites.type, "cards"),
          inArray(matches.league, [...CARDS_COVERED_LEAGUES]),
        ),
        isNull(palpiteOutcomes.id),
        lt(matches.kickoffAt, cutoff),
        // O compartilhado também: o link público continua abrindo depois de um regen, e
        // não pode ficar "Em aberto" pra sempre (ADR 0075).
        or(isNewestPalpiteSetOfSide(), isNotNull(palpiteSets.sharedAt)),
      )
    )
    .orderBy(desc(matches.kickoffAt));

  // NARROW-not-cast: o predicado inArray garante em runtime que `type` é settleable,
  // mas o Drizzle não refina o tipo do resultado a partir dele. Estreitamos por
  // type-guard sobre a row (filter), descartando qualquer linha fora da tupla (nunca
  // deve acontecer dado o gate SQL — defense-in-depth).
  return rows.filter(rowHasSettleableType);
}

/** Os campos da manchete que a lista de jogos mostra (sem o resto do jsonb). */
export type ListPalpiteHeadlineRow = {
  id: string;
  verdict: string;
  narrative: string;
  confidence: string | null;
  probableScore: unknown;
};

/**
 * Lista de jogos (/jogos): o palpite mais recente do usuário em cada jogo e o placar
 * provável (a linha exact_score). Uma leitura só (DISTINCT ON match_id), sem N+1, e só
 * os campos da manchete que a linha usa (o jsonb inteiro carrega o raciocínio). O set
 * mais recente vale mesmo sem manchete (como na página do jogo): aí o jogo fica fora do
 * Map e a linha mostra só "analisado".
 */
export async function getLatestPalpiteHeadlinesForMatches(args: {
  matchIds: string[];
  userId: string;
}): Promise<Map<string, ListPalpiteHeadlineRow>> {
  if (args.matchIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([palpiteSets.matchId], {
      matchId: palpiteSets.matchId,
      id: palpiteSets.id,
      verdict: sql<string | null>`${palpiteSets.headline}->>'verdict'`,
      narrative: sql<string | null>`${palpiteSets.headline}->>'narrative'`,
      confidence: sql<string | null>`${palpiteSets.headline}->>'confidence'`,
      probableScore: palpites.params,
    })
    .from(palpiteSets)
    .leftJoin(
      palpites,
      and(eq(palpites.palpiteSetId, palpiteSets.id), eq(palpites.type, "exact_score"))
    )
    .where(
      and(inArray(palpiteSets.matchId, args.matchIds), eq(palpiteSets.userId, args.userId))
    )
    .orderBy(palpiteSets.matchId, desc(palpiteSets.createdAt), desc(palpiteSets.id));
  const out = new Map<string, ListPalpiteHeadlineRow>();
  for (const r of rows) {
    if (!r.verdict) continue;
    out.set(r.matchId, {
      id: r.id,
      verdict: r.verdict,
      narrative: r.narrative ?? "",
      confidence: r.confidence,
      probableScore: r.probableScore,
    });
  }
  return out;
}
