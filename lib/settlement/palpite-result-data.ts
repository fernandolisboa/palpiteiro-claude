import type { PalpiteResultData } from "@/db/schema";
import type { NormalizedFixtureEvents } from "@/lib/providers/sports-data/types";
import type { FinalMatch } from "@/lib/settlement/by-match";

// Módulo LEAF dedicado (#354) — NÃO em schemas.ts. `schemas.ts` é o caminho de VALOR
// (ResultData rico) e fica zod-only pra preservar o grafo acíclico schemas → money →
// registry. O caminho de PALPITE usa a forma ESTREITA `PalpiteResultData`; este módulo
// a constrói com o split do 1º tempo (first_half_score) + quem marcou primeiro
// (first_to_score, derivado dos eventos de regulação). Importa o tipo
// `NormalizedFixtureEvents` do provider — fronteira de tipos-de-provider permitida
// FORA de schemas.ts (o caminho de valor já faz isso no orquestrador settle.ts).

type Score = { home: number; away: number };

// Quem marcou primeiro pelos eventos, quando os DOIS lados marcaram (o resto sai do
// placar, abaixo). undefined em qualquer ambiguidade, nunca o lado errado:
//  - sem eventos, ou placar com gols e lista de regulação vazia (feed incompleto)
//  - PRIMEIRO gol é own goal (o time do evento de OG não foi verificado ao vivo, ADR 0025;
//    own goals mais tarde não afetam)
//  - PRIMEIRO gol sem o time identificado
//  - minuto null no PRIMEIRO gol, ou empate de minuto entre lados opostos no topo
function firstToScoreFromEvents(
  events: NormalizedFixtureEvents,
): "home" | "away" | undefined {
  if (events.eventsAvailable !== true) return undefined;

  const regulationGoals = events.goals.filter((g) => g.isRegulation);
  if (regulationGoals.length === 0) return undefined;

  // Ordena por minuto ascendente. Um minuto null é não-ordenável → empurrado pro fim;
  // se ele acabar no topo (todos null) o guard abaixo pega.
  const sorted = [...regulationGoals].sort((a, b) => {
    if (a.minute === null) return 1;
    if (b.minute === null) return -1;
    return a.minute - b.minute;
  });

  const first = sorted[0];

  // Minuto null no primeiro gol relevante → ambíguo, não ordenável → PENDING.
  if (first.minute === null) return undefined;

  // Empate de minuto entre lados OPOSTOS no topo → ambíguo (não dá pra saber a ordem).
  // Mesmo minuto + mesmo lado → sem ambiguidade (o lado é determinado).
  const tiedOpposite = sorted.some(
    (g) =>
      g !== first &&
      g.minute === first.minute &&
      g.teamSide !== first.teamSide,
  );
  if (tiedOpposite) return undefined;

  // PRIMEIRO gol relevante é own goal → AMBÍGUO (semântica de ev.team em OG não
  // verificada ao vivo, ADR 0025) → PENDING. Relaxar só após inspecionar um payload
  // real de OG.
  if (first.isOwnGoal) return undefined;

  return first.teamSide ?? undefined;
}

// Quem marcou primeiro quando o placar já responde (#690): ninguém, um lado só no jogo,
// ou um lado só até o intervalo. undefined = os dois marcaram e a ordem só sai dos eventos.
function firstToScoreFromScores(
  final: Score,
  halftime: Score | null,
): "home" | "away" | "none" | undefined {
  if (final.home === 0 && final.away === 0) return "none";
  return onlyScorer(final) ?? (halftime ? onlyScorer(halftime) : undefined);
}

function onlyScorer(score: Score): "home" | "away" | undefined {
  if (score.home > 0 && score.away === 0) return "home";
  if (score.away > 0 && score.home === 0) return "away";
  return undefined;
}

/**
 * Constrói o `PalpiteResultData` ESTREITO a partir do regulationScore ao vivo (90'),
 * mais (opcionalmente) o split do 1º tempo e os eventos de gol. Independente do
 * `ResultDataSchema` de valor. Campos novos undefined quando o dado falta → a regra
 * correspondente lança MissingDataError.
 */
export function palpiteResultDataFrom(
  regulationScore: Score,
  opts: {
    halftimeScore?: Score | null;
    events?: NormalizedFixtureEvents;
  } = {},
): PalpiteResultData {
  const totalGoals = regulationScore.home + regulationScore.away;
  const base: PalpiteResultData = {
    homeScore: regulationScore.home,
    awayScore: regulationScore.away,
    totalGoals,
  };

  // Intervalo com mais gols que o fim é dado errado do provider: conta como ausente.
  const halftime =
    opts.halftimeScore &&
    opts.halftimeScore.home <= regulationScore.home &&
    opts.halftimeScore.away <= regulationScore.away
      ? opts.halftimeScore
      : null;
  if (halftime) {
    base.halftimeHomeScore = halftime.home;
    base.halftimeAwayScore = halftime.away;
  }

  if (opts.events) base.eventsAvailable = opts.events.eventsAvailable === true;
  const firstToScore =
    firstToScoreFromScores(regulationScore, halftime) ??
    (opts.events ? firstToScoreFromEvents(opts.events) : undefined);
  if (firstToScore !== undefined) base.firstToScore = firstToScore;

  return base;
}

/**
 * Fatos do jogo pra uma linha de palpite ou de aposta. Os eventos custam uma chamada a
 * mais: só vão atrás deles quando a linha precisa de quem marcou primeiro e o placar não
 * responde.
 */
export async function palpiteFacts(
  match: FinalMatch,
  opts: { needsFirstToScore: boolean },
): Promise<PalpiteResultData> {
  const { regulationScore, halftimeScore } = match;
  const fromScores = palpiteResultDataFrom(regulationScore, { halftimeScore });
  if (!opts.needsFirstToScore || fromScores.firstToScore !== undefined) {
    return fromScores;
  }
  return palpiteResultDataFrom(regulationScore, {
    halftimeScore,
    events: await match.events(),
  });
}
