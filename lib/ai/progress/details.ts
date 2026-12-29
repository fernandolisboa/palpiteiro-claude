// O que cada etapa encontrou, em frases curtas pro "Ver raciocínio" (ADR 0065). Puro:
// recebe o que o pipeline já tem em mãos e devolve linhas prontas. Mesmas regras da copy
// das etapas (steps.ts): português conversacional, sem termo de valor (nem "odds"), sem
// %, sem nome de casa de aposta, e desfalques só em contagem (nunca o nome do jogador;
// o artilheiro escolhido por uma análise aparece como em "Ler análise completa").
// Números de jogo (gols esperados, posição na tabela, placar) podem.

import { applyJudgments } from "@/lib/ai/judgments/apply";
import type { JudgmentAnswers } from "@/lib/ai/judgments/types";
import { judgmentFactorPhrases, selectionLabel } from "@/lib/ai/markets/_narrator/labels";
import type {
  NormalizedFixture,
  NormalizedLineup,
  NormalizedStanding,
} from "@/lib/providers/sports-data/types";
import type { ModelScoreline } from "@/lib/quant/match-model";
import { newsFactorOrigins } from "@/lib/match-news/apply";
import { newsFactorPhrase } from "@/lib/match-news/labels";
import type { MatchModelNews } from "@/lib/match-news/types";
import { claimEffect } from "@/lib/user-palpite/evidence";

import { STEP_NOTES, newsBatchTimeLabel, newsFactorsLabel } from "./steps";
import { ofTeam } from "@/lib/text/team-article";
import { plural } from "@/lib/text/plural";

type Teams = { home: string; away: string };

const FORM_SHOWN = 5;

// Resultado de um jogo da forma, do ponto de vista do dono da forma.
function formLetter(fixture: NormalizedFixture, team: string): "V" | "E" | "D" | null {
  const { home, away } = fixture.score;
  if (fixture.status !== "finished" || home === null || away === null) return null;
  const own = fixture.homeTeam === team ? home : fixture.awayTeam === team ? away : null;
  const other = fixture.homeTeam === team ? away : home;
  if (own === null) return null;
  return own > other ? "V" : own < other ? "D" : "E";
}

function formLine(team: string, form: readonly NormalizedFixture[]): string | null {
  const letters = [...form]
    .sort((a, b) => b.kickoffTimestampMs - a.kickoffTimestampMs)
    .map((m) => formLetter(m, team))
    .filter((l): l is "V" | "E" | "D" => l !== null)
    .slice(0, FORM_SHOWN);
  if (letters.length === 0) return null;
  return `Forma recente ${ofTeam(team)} (mais novo primeiro): ${letters.join(" ")}`;
}

function positionOf(standings: NormalizedStanding | undefined, team: string): number | null {
  if (!standings) return null;
  for (const table of standings.tables) {
    const row = table.teams.find((t) => t.team === team);
    if (row) return row.position;
  }
  return null;
}

function h2hLine(h2h: readonly NormalizedFixture[], teams: Teams): string | null {
  let home = 0;
  let draws = 0;
  let away = 0;
  for (const m of h2h) {
    const letter = formLetter(m, teams.home);
    if (letter === "V") home += 1;
    else if (letter === "E") draws += 1;
    else if (letter === "D") away += 1;
  }
  const total = home + draws + away;
  if (total === 0) return null;
  return `Últimos ${plural(total, "confronto", "confrontos")}: ${plural(home, "vitória", "vitórias")} ${ofTeam(teams.home)}, ${plural(draws, "empate", "empates")}, ${plural(away, "vitória", "vitórias")} ${ofTeam(teams.away)}`;
}

export function sportsDataDetail(args: {
  teams: Teams;
  homeForm: readonly NormalizedFixture[];
  awayForm: readonly NormalizedFixture[];
  h2h: readonly NormalizedFixture[];
  standings?: NormalizedStanding;
  absences: { home: number; away: number } | null;
  lineups: NormalizedLineup | null | undefined;
}): string[] {
  const { teams } = args;
  const lines: (string | null)[] = [
    formLine(teams.home, args.homeForm),
    formLine(teams.away, args.awayForm),
    h2hLine(args.h2h, teams),
  ];
  const homePos = positionOf(args.standings, teams.home);
  const awayPos = positionOf(args.standings, teams.away);
  if (homePos !== null && awayPos !== null) {
    lines.push(`Tabela: ${teams.home} em ${homePos}º, ${teams.away} em ${awayPos}º`);
  }
  if (args.absences === null) {
    lines.push("Lista de desfalques indisponível agora");
  } else if (args.absences.home + args.absences.away === 0) {
    lines.push("Nenhum desfalque informado para os dois times");
  } else {
    lines.push(
      `Na lista de desfalques: ${args.absences.home} ${ofTeam(teams.home)}, ${args.absences.away} ${ofTeam(teams.away)}`,
    );
  }
  lines.push(
    args.lineups &&
      args.lineups.home.starters.length > 0 &&
      args.lineups.away.starters.length > 0
      ? "Escalações confirmadas"
      : "Escalações ainda não divulgadas",
  );
  return lines.filter((l): l is string => l !== null);
}

const ONE_DECIMAL = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

// Placar de maior chance na matriz do modelo.
function likeliestScore(model: ModelScoreline): { home: number; away: number } | null {
  let best: { home: number; away: number; p: number } | null = null;
  model.matrix.cells.forEach((row, h) =>
    row.forEach((p, a) => {
      if (!best || p > best.p) best = { home: h, away: a, p };
    }),
  );
  return best;
}

export function modelDetail(model: ModelScoreline, teams: Teams): string[] {
  const lines = [
    `Gols esperados antes do contexto do jogo: ${teams.home} ${ONE_DECIMAL.format(model.lambdaHome)}, ${teams.away} ${ONE_DECIMAL.format(model.lambdaAway)}`,
  ];
  const score = likeliestScore(model);
  if (score) {
    lines.push(`Placar mais provável pelo modelo base: ${score.home}–${score.away}`);
  }
  lines.push(
    model.source === "dixon_coles"
      ? "Força de ataque e defesa dos times recalculada todo dia com os jogos da liga"
      : "Modelo de reserva: estimativa pela campanha dos times na tabela",
  );
  return lines;
}

// Os fatores de contexto que o JEV marcou e que mexem nas chances, em frases sem número.
export function jevDetail(answers: JudgmentAnswers | null, teams: Teams): string[] {
  if (!answers) return [];
  const { multipliers } = applyJudgments({ lambdaHome: 1, lambdaAway: 1 }, answers);
  const phrases = judgmentFactorPhrases(answers, multipliers, teams);
  return phrases.length > 0
    ? phrases
    : ["Nenhum fator de contexto (desfalques, rodízio, peso do jogo) mexeu nas chances"];
}

export function userContextDetail(user: { moved: boolean; notes: readonly string[] }): string[] {
  return [
    user.moved
      ? "O que você contou mexeu nas chances do modelo"
      : "O que você contou foi lido, sem mexer nas chances do modelo",
    ...user.notes,
  ];
}

// Notícias usadas no palpite, agrupadas pela fonte (#670): "3 notícias do ge",
// "1 notícia da busca na web". Item sem fonte conta como "usada no palpite".
const NEWS_SOURCE_PHRASE = { ge: "do ge", web_search: "da busca na web" } as const;

export function newsDetail(
  results: readonly { source?: keyof typeof NEWS_SOURCE_PHRASE }[],
): string[] {
  const counts = new Map<keyof typeof NEWS_SOURCE_PHRASE | "other", number>();
  for (const r of results) {
    const key = r.source ?? "other";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const noun = (n: number) => `${n} ${n === 1 ? "notícia" : "notícias"}`;
  return [...counts].map(([key, n]) =>
    key === "other"
      ? `${noun(n)} ${n === 1 ? "usada" : "usadas"} no palpite`
      : `${noun(n)} ${NEWS_SOURCE_PHRASE[key]}`,
  );
}

const NEWS_ORIGIN_DETAIL = {
  confirmed: "confirmado pelos nossos dados",
  unverified: "não conferido com os nossos dados",
} as const;

const pickPlural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/**
 * O que as notícias guardadas fizeram no número (#672, PLAN-672 §8.1), em linhas do
 * código: cada fator movido ("Desfalque na defesa do Flamengo, segundo o ge (não
 * conferido com os nossos dados)"), as notícias que o modelo já considerava, as
 * contraditas e as notas sem efeito. Nunca a frase da matéria nem nome de jogador.
 */
export function newsFactorsDetail(
  news: Pick<MatchModelNews, "claims" | "notes">,
  jev: JudgmentAnswers | null,
  teams: Teams,
): string[] {
  const lines: string[] = [];
  const origins = newsFactorOrigins(news.claims, jev);
  for (const [id, strength] of Object.entries(origins)) {
    if (!strength) continue;
    lines.push(
      `${newsFactorPhrase(id as keyof typeof origins, teams)}, segundo o ge (${NEWS_ORIGIN_DETAIL[strength]})`,
    );
  }
  const movedRefs = new Set<string>();
  const consideredRefs = new Set<string>();
  const contradictedRefs = new Set<string>();
  for (const c of news.claims) {
    const effect = claimEffect(c, jev);
    if (effect.moved.length > 0) for (const r of c.sources) movedRefs.add(r);
    else if (c.status === "contradicted") for (const r of c.sources) contradictedRefs.add(r);
    else if (effect.alreadyConsidered) for (const r of c.sources) consideredRefs.add(r);
  }
  const considered = [...consideredRefs].filter((r) => !movedRefs.has(r)).length;
  const contradicted = [...contradictedRefs].filter(
    (r) => !movedRefs.has(r) && !consideredRefs.has(r),
  ).length;
  if (considered > 0) {
    lines.push(
      `${considered} ${pickPlural(considered, "notícia concordou", "notícias concordaram")} com o que o modelo já considerava`,
    );
  }
  if (contradicted > 0) {
    lines.push(
      `${contradicted} ${pickPlural(contradicted, "notícia contradita pelos nossos dados ficou", "notícias contraditas pelos nossos dados ficaram")} de fora`,
    );
  }
  for (const note of news.notes) {
    lines.push(`${note.charAt(0).toUpperCase()}${note.slice(1)}, sem efeito nos números`);
  }
  return lines;
}

/**
 * O passo de notícias do caminho GUARDADO (#672): rótulo e linhas. `applied` = a notícia
 * aplicada neste run (predict code_jev); null = só texto (sem a parte "· K viraram
 * fator"). `itemsRead` = notícias do lote na janela.
 */
export function storedNewsStep(args: {
  status: "ok" | "empty";
  itemsRead: number;
  checkedAt: Date;
  applied: {
    news: MatchModelNews;
    jev: JudgmentAnswers | null;
    factorItems: number;
    teams: Teams;
  } | null;
  now: Date;
}): { label: string; detail: string[] } {
  const when = `Notícias do ge conferidas pela última vez ${newsBatchTimeLabel(args.checkedAt, args.now)}`;
  if (args.status === "empty" || args.itemsRead === 0) {
    return { label: STEP_NOTES.newsNoneGe, detail: [when] };
  }
  return {
    label: newsFactorsLabel({
      itemsRead: args.itemsRead,
      factors: args.applied ? args.applied.factorItems : null,
      at: args.checkedAt,
      now: args.now,
    }),
    detail: args.applied
      ? newsFactorsDetail(args.applied.news, args.applied.jev, args.applied.teams)
      : [],
  };
}

type AnalysisLine = {
  marketKey?: string;
  marketLabel: string;
  recommendation?: string;
  recommendedLabel: string | null;
  isPass: boolean;
  line?: number | null;
};

// Mercados de resultado: a escolha sai com o nome do time ("vitória do Palmeiras"), nunca
// "Casa"/"Fora" (que se confundia com o palpite, #668).
const TEAM_LABEL_MARKETS = new Set(["match_result", "double_chance"]);

function choiceLabel(a: AnalysisLine, teams: Teams): string | null {
  if (a.marketKey && a.recommendation && TEAM_LABEL_MARKETS.has(a.marketKey)) {
    const label = selectionLabel(a.marketKey, a.recommendation, teams, a.line ?? null);
    return /^(Vitória|Empate)\b/.test(label) ? label[0].toLowerCase() + label.slice(1) : label;
  }
  return a.recommendedLabel;
}

// Uma linha por análise que alimentou o palpite: o mercado e o preço que ela destacou.
// Antes do jogo a escolha de cada análise é de PREÇO (a seleção de maior vantagem), não o
// palpite (#668): a linha diz isso. Ao vivo, como antes: o que a leitura escolheu.
export function analysesDetail(
  analyses: readonly AnalysisLine[],
  teams?: Teams,
  opts: { live?: boolean } = {},
): string[] {
  if (opts.live || !teams) {
    return analyses.map((a) =>
      a.isPass || !a.recommendedLabel
        ? `${a.marketLabel}: sem escolha neste mercado`
        : `${a.marketLabel}: ${a.recommendedLabel}`,
    );
  }
  return analyses.map((a) => {
    const choice = a.isPass ? null : choiceLabel(a, teams);
    return choice
      ? `${a.marketLabel}: preço mais interessante em ${choice}`
      : `${a.marketLabel}: nenhum preço chamou atenção`;
  });
}

function outcomePhrase(
  pick: { outcome: "home" | "draw" | "away" },
  teams: Teams,
): string {
  if (pick.outcome === "home") return `vitória ${ofTeam(teams.home)}`;
  if (pick.outcome === "away") return `vitória ${ofTeam(teams.away)}`;
  return "empate";
}

// De onde saiu o palpite (#668, ADR 0072), numa frase sem número de chance.
export function pickDetail(
  pick: {
    source: "market" | "dc_jev";
    outcome: "home" | "draw" | "away";
    score: { home: number; away: number };
  } | null,
  teams: Teams,
  opts: { live?: boolean } = {},
): string[] {
  if (opts.live) {
    return ["Palpite ao vivo: o placar final escolhido pela IA sobre o modelo em jogo"];
  }
  if (!pick) {
    return ["Palpite escolhido pela IA: sem preço nem modelo de placar para este jogo"];
  }
  const head = `Palpite: ${outcomePhrase(pick, teams)}, ${pick.score.home}–${pick.score.away}`;
  return pick.source === "market"
    ? [`${head}. O resultado mais provável pelos preços do jogo, com o contexto do jogo por cima`]
    : [`${head}. O resultado mais provável pelo modelo de força dos times, com o contexto do jogo por cima`];
}

const CONFIDENCE_WORD = { baixa: "baixa", media: "média", alta: "alta" } as const;

// A confiança vem do motor (#649): a chance do resultado do placar provável, em palavra.
export function synthesisDetail(
  confidence: { level: keyof typeof CONFIDENCE_WORD } | null,
): string[] {
  return confidence
    ? [
        `Confiança do palpite: ${CONFIDENCE_WORD[confidence.level]}, pela chance que o modelo dá a esse resultado`,
      ]
    : ["Confiança do palpite: sem a chance do modelo pra esse jogo"];
}
