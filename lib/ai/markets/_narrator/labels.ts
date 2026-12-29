import type { JudgmentMultipliers } from "@/lib/ai/judgments/apply";
import type { LineupChangeBucket } from "@/lib/ai/judgments/lineup-vocabulary";
import type {
  JudgmentAbsenceInput,
  LineupLeftOut,
  LineupSummary,
} from "@/lib/ai/judgments/state";
import type {
  JudgmentAnswers,
  JudgmentFactor,
  JudgmentQuestionId,
  TeamSide,
} from "@/lib/ai/judgments/types";

import { KEY_FACTOR_MAX_CHARS } from "./prompt";
import type { FactorOrigin, FactorOrigins, NarratorTeams } from "./types";
import { ofTeam, theTeam, theTeamCap } from "@/lib/text/team-article";

// Número em PT-BR (vírgula decimal).
export function fmtNumber(n: number, digits = 1): string {
  return n.toFixed(digits).replace(".", ",");
}

// Rótulos das seleções, o 1º é o de exibição e os demais são apelidos que a
// checagem de fidelidade procura no texto (lado contraditório).
export function selectionAliases(
  marketKey: string,
  key: string,
  teams: NarratorTeams,
  line: number | null
): string[] {
  const l = line === null ? null : fmtNumber(line);
  const lDot = line === null ? null : line.toFixed(1);
  switch (marketKey) {
    case "over_under":
      if (key === "over") {
        return [
          `Mais de ${l} gols (over ${l})`,
          `mais de ${l} gols`,
          `mais de ${lDot} gols`,
          `over ${l}`,
          `over ${lDot}`,
          "over",
        ];
      }
      if (key === "under") {
        return [
          `Menos de ${l} gols (under ${l})`,
          `menos de ${l} gols`,
          `menos de ${lDot} gols`,
          `under ${l}`,
          `under ${lDot}`,
          "under",
        ];
      }
      break;
    case "match_result":
      if (key === "home") return [`Vitória ${ofTeam(teams.home)}`, teams.home];
      if (key === "draw") return ["Empate", "empate"];
      if (key === "away") return [`Vitória ${ofTeam(teams.away)}`, teams.away];
      break;
    case "btts":
      // Nunca "sim"/"não" soltos: casariam com qualquer frase ("palpite não é
      // garantia") e gerariam falso positivo na fidelidade.
      if (key === "yes") {
        return [
          "Ambas marcam: sim",
          "ambos marcam: sim",
          "ambas marcam sim",
          "ambos marcam sim",
          "as duas equipes marcam",
        ];
      }
      if (key === "no") {
        return [
          "Ambas marcam: não",
          "ambos marcam: não",
          "ambas marcam não",
          "ambos marcam não",
          "as duas equipes não marcam",
        ];
      }
      break;
    case "double_chance":
      if (key === "home_or_draw") {
        return [`${teams.home} ou empate`, "casa ou empate"];
      }
      if (key === "away_or_draw") {
        return [
          `Empate ou ${teams.away}`,
          `${teams.away} ou empate`,
          "empate ou fora",
        ];
      }
      if (key === "home_or_away") {
        return [`${teams.home} ou ${teams.away}`, "casa ou fora"];
      }
      break;
  }
  return [key];
}

export function selectionLabel(
  marketKey: string,
  key: string,
  teams: NarratorTeams,
  line: number | null
): string {
  return selectionAliases(marketKey, key, teams, line)[0];
}

// ─── Fatores JEV → frases PT-BR (sem números) ─────────────────────────────────

const FACTOR_PHRASE: Record<
  JudgmentFactor,
  (team: string, opponent: string) => string
> = {
  // narrator_v1.4 (#619): na v3 do JEV o fator também sobe por titular poupado.
  attack_weakened: (team) =>
    `Desfalques ou titulares poupados tiram ${ofTeam(team)} uma peça ofensiva central (ataque ${ofTeam(team)} ajustado para baixo)`,
  defense_weakened: (team, opponent) =>
    `Desfalques ou titulares poupados atingem a defesa ou o goleiro titular ${ofTeam(team)} (gols esperados ${ofTeam(opponent)} ajustados para cima)`,
  rotation_risk: (team) =>
    `${theTeamCap(team)} tende a escalar um time poupado ou rotacionado (ataque ajustado para baixo)`,
  high_stakes: (team) =>
    `Jogo de peso na tabela para ${theTeam(team)} (ataque ajustado levemente para cima)`,
};

const FACTORS: readonly JudgmentFactor[] = [
  "attack_weakened",
  "defense_weakened",
  "rotation_risk",
  "high_stakes",
];
const SIDES: readonly TeamSide[] = ["home", "away"];

const STRONG_SIGNAL = 0.8;

const ORIGIN_LABEL: Record<
  FactorOrigin["by"],
  Record<FactorOrigin["strength"], string>
> = {
  user: {
    confirmed: "(informado por você)",
    unverified: "(informado por você, não conferido)",
  },
  // narrator_v1.6 / palpites_v15 (#672): notícia do ge que moveu o fator.
  news: {
    confirmed: "(segundo o ge, confirmado pelos nossos dados)",
    unverified: "(segundo o ge, não conferido)",
  },
};

// Só os fatores que de fato moveram λ (multiplicador ≠ 1, ou seja noul > 0.5). Com o
// contexto extra (#565) ou as notícias (#672), `origin.origins` diz quais fatores o
// usuário ou a notícia moveu: a frase ganha a origem e a força ("sinal forte/moderado")
// vem SÓ do valor do JEV, nunca do noul (sem JEV acima do neutro, a frase sai sem força).
export function judgmentFactorPhrases(
  answers: JudgmentAnswers | null,
  multipliers: JudgmentMultipliers | null,
  teams: NarratorTeams,
  origin?: { jev: JudgmentAnswers | null; origins: FactorOrigins }
): string[] {
  if (!answers || !multipliers) return [];
  const moved = new Map<JudgmentQuestionId, number>();
  for (const side of SIDES) {
    for (const [id, m] of Object.entries(multipliers[side].factors)) {
      if (m !== undefined && m !== 1) moved.set(id as JudgmentQuestionId, m);
    }
  }
  const strengthOf = (value: number) =>
    value >= STRONG_SIGNAL ? "sinal forte" : "sinal moderado";
  const phrases: string[] = [];
  for (const factor of FACTORS) {
    for (const side of SIDES) {
      const id: JudgmentQuestionId = `${factor}_${side}`;
      if (!moved.has(id)) continue;
      const team = side === "home" ? teams.home : teams.away;
      const opponent = side === "home" ? teams.away : teams.home;
      const phrase = FACTOR_PHRASE[factor](team, opponent);
      const from = origin?.origins[id];
      if (!from) {
        phrases.push(capKeyFactor(`${phrase} — ${strengthOf(answers[id].value)}`));
        continue;
      }
      const jevValue = origin?.jev?.[id]?.value ?? 0;
      const strength = jevValue > 0.5 ? ` — ${strengthOf(jevValue)}` : "";
      phrases.push(withOriginLabel(`${phrase}${strength}`, ORIGIN_LABEL[from.by][from.strength]));
    }
  }
  return phrases;
}

// ─── Desfalque → função em PT-BR (nunca o nome) ───────────────────────────────

const POSITION_PT: Record<string, string> = {
  goalkeeper: "goleiro",
  defender: "defensor",
  midfielder: "meio-campista",
  forward: "atacante",
};

const STATUS_PT: Record<string, string> = {
  injured: "lesionado",
  suspended: "suspenso",
  doubtful: "dúvida",
};

export function describeAbsencePt(input: JudgmentAbsenceInput): string {
  const { position, isRegularStarter, isTopScorer } = input;
  let role = "jogador";
  if (position) {
    const base = POSITION_PT[position];
    if (isRegularStarter === undefined) role = base;
    else if (position === "goalkeeper") {
      role = isRegularStarter ? "goleiro titular" : "goleiro reserva";
    } else role = `${base} ${isRegularStarter ? "titular" : "reserva"}`;
  }
  if (isTopScorer) role = `${role}, artilheiro do time`;
  return `${role} (${STATUS_PT[input.injury.status] ?? input.injury.status})`;
}

// ─── Escalação confirmada → frases PT-BR (#619, reconferência; nunca o nome) ──

const LEFT_OUT_PLACE_PT: Record<
  NonNullable<LineupLeftOut["whereabouts"]>,
  string
> = {
  bench: "no banco",
  out_of_squad: "fora da lista",
};

const CHANGES_PT: Record<LineupChangeBucket, string> = {
  "0-2": "0 a 2 mudanças por escolha",
  "3-4": "3 a 4 mudanças por escolha",
  "5+": "5 ou mais mudanças por escolha",
};

// Quantos papéis citar entre parênteses; o resto vira "e mais N".
const LEFT_OUT_ROLES_MAX = 3;

function leftOutRolePt(entry: LineupLeftOut): string {
  const base = entry.position
    ? entry.position === "goalkeeper"
      ? "goleiro titular"
      : `${POSITION_PT[entry.position]} titular`
    : "titular";
  return entry.whereabouts
    ? `${base} ${LEFT_OUT_PLACE_PT[entry.whereabouts]}`
    : base;
}

function lineupNoteForTeam(
  summary: LineupSummary,
  team: string,
  startingAbsentees: number,
): string | null {
  if (summary.status !== "announced") return null;
  const { changes, leftOut } = summary;
  const absentees =
    startingAbsentees === 0
      ? ""
      : startingAbsentees === 1
        ? "; 1 jogador listado como desfalque está entre os titulares"
        : `; ${startingAbsentees} jogadores listados como desfalque estão entre os titulares`;
  // "Escalação: <time>" (sem artigo: "do"/"da" depende do time).
  const build = (rolesMax: number): string => {
    if (changes === null) {
      return `Escalação: ${team} sem comparação com o time titular habitual${absentees}`;
    }
    let phrase = `Escalação: ${team} com ${CHANGES_PT[changes]} em relação ao time titular habitual`;
    if (leftOut.length > 0 && rolesMax > 0) {
      const roles = leftOut.slice(0, rolesMax).map(leftOutRolePt);
      const more = leftOut.length - roles.length;
      phrase += ` (${roles.join(", ")}${more > 0 ? ` e mais ${more}` : ""})`;
    }
    return `${phrase}${absentees}`;
  };
  // A frase também é fator-chave: cabe em KEY_FACTOR_MAX_CHARS citando menos papéis
  // (nome de time longo) e, no limite, cortada.
  for (let n = LEFT_OUT_ROLES_MAX; n >= 0; n--) {
    const phrase = build(n);
    if (phrase.length <= KEY_FACTOR_MAX_CHARS) return phrase;
  }
  return capKeyFactor(build(0));
}

// A frase é fator-chave: com nomes longos, corta o texto do fator (com reticências) e
// mantém a origem inteira no fim, tudo dentro de KEY_FACTOR_MAX_CHARS. Nomes de tamanho
// normal cabem e a frase sai byte a byte igual.
function withOriginLabel(head: string, label: string): string {
  const room = KEY_FACTOR_MAX_CHARS - label.length - 1;
  const fitted = head.length <= room ? head : `${head.slice(0, room - 1).trimEnd()}…`;
  return `${fitted} ${label}`;
}

/** Corta uma frase de fator-chave no limite do schema, com reticências. */
export function capKeyFactor(phrase: string): string {
  return phrase.length <= KEY_FACTOR_MAX_CHARS
    ? phrase
    : `${phrase.slice(0, KEY_FACTOR_MAX_CHARS - 1).trimEnd()}…`;
}

/**
 * Notas da escalação confirmada pra reconferência (#619): uma frase por time com a
 * escalação anunciada (mudanças por escolha, papéis dos titulares habituais fora e
 * desfalcados da lista do provider que vão começar jogando). Sem nome de jogador: a
 * entrada já é o LineupSummary (papéis), que é o que sai de state.ts.
 */
export function lineupNotePhrases(
  lineup: { home: LineupSummary; away: LineupSummary },
  teams: NarratorTeams,
  startingAbsentees: { home: number; away: number } = { home: 0, away: 0 },
): string[] {
  return [
    lineupNoteForTeam(lineup.home, teams.home, startingAbsentees.home),
    lineupNoteForTeam(lineup.away, teams.away, startingAbsentees.away),
  ].filter((p): p is string => p !== null);
}
