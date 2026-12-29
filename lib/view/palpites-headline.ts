import type { PalpiteHeadline } from "@/db/schema";
import { namesBookmaker, withoutBookmakerNames } from "@/lib/ai/language-guards";
import { ExactScoreParamsSchema } from "@/lib/ai/palpites/cartridges/cartridge";
import { parseReasoning, type ReasoningStep } from "@/lib/ai/progress/protocol";
import type {
  PalpiteLineOutcome,
  PalpiteSetWithLines,
} from "@/lib/db/queries/palpites";
import type { SupportedLeague } from "@/lib/providers/sports-data/leagues";
import { isCardsCovered } from "@/lib/settlement/cards-coverage";
import { settledResultState, voidNote } from "@/lib/view/result-state";
import type { ListPalpiteView } from "@/lib/view/types";
import {
  toWeighedView,
  type PalpiteWeighedView,
  type WeighedTeams,
} from "@/lib/view/palpite-weighed";
import { livePalpiteLabel } from "@/lib/live/readings";
import { readLiveStamp } from "@/lib/live/stamp";

// View da MANCHETE palpite-first (ADR 0030 / #353). Consumida pelo HERO (#351). ZERO
// número de valor — firewall leg (c): mesmo que a manchete derive de análises que
// carregam edge/EV/odd, NENHUM número de valor cruza pra cá. Espelha o descarte de
// `lib/view/palpites.ts:79` (que joga fora o aiCall integralmente).

// Disclaimer regulatório ESTÁTICO da manchete value-aware (ADR 0031 §5 / #376). É um
// INVARIANTE — rótulo fixo na cara do usuário, NÃO dado per-palpite: por isso é constante
// de render (fonte única, #378 restiliza), não um campo de PalpiteHeadlineView nem do
// jsonb (sem migration, sem schema). Firewall-safe por construção: ZERO linguagem de valor
// (asserido por teste). Espelha docs/ops/05-legal-compliance.md §3 (aviso de risco) / §5
// (ferramenta informativa, não casa de apostas).
export const PALPITE_DISCLAIMER =
  "É só um palpite, não é recomendação de aposta." as const;

// #354: uma DIMENSÃO settleable secundária (margin/clean_sheet/first_half_score/
// first_to_score) — um rótulo (placar/proposição, NUNCA número de valor) + o badge
// acertou/errou/pendente. exact_score NÃO entra aqui (é a manchete/placar central).
export type PalpiteDimensionView = {
  label: string;
  // null = em aberto. "fun" = cartões numa liga sem fonte pra conferir: nunca liquida,
  // então nunca pode dizer "Em aberto".
  badge: PalpiteBadge | "fun";
};

/** null = em aberto. */
export type PalpiteBadge = "won" | "lost" | "void" | "unchecked" | null;

export type PalpiteConfidenceWord = "baixa" | "media" | "alta";

export type PalpiteHeadlineView = {
  verdict: string;
  probableScore: { home: number; away: number };
  // Pelo motor desde o #649; null = sem chip. Só a palavra: a P (`confidenceProbPct` do
  // jsonb) NÃO cruza pra view (firewall).
  confidence: PalpiteConfidenceWord | null;
  narrative: string;
  citedMarkets: string[];
  // Settlement do placar provável (a linha exact_score). null = pendente OU sem placar.
  // SEM número de valor — só o badge.
  badge: PalpiteBadge;
  // Por que foi anulado ou não deu pra conferir (ADR 0075). Ausente nos outros estados e
  // na anulação manual, que não tem motivo gravado.
  voidNote?: string;
  // #354: as dimensões settleable secundárias (a "ficha"). OBRIGATÓRIO (não opcional) —
  // força AMBOS os call-sites (fresh + reload) a popular, sem glitch sumir/aparecer.
  // Pode ser `[]` (o scorecard se esconde inteiro).
  dimensions: PalpiteDimensionView[];
  // ADR 0032 / #378: as fontes de notícia REAIS (título+URL) que alimentaram o palpite,
  // capturadas via web search (#377) e persistidas em `headline.sources`. OPCIONAL: sets
  // pré-#377 e o caso "sem notícia" não carregam (o HERO esconde a seção inteira).
  // FIREWALL-SAFE por construção: {title,url} é TOOL OUTPUT (nunca prosa do LLM), então NÃO
  // entra no guard containsValueLanguage — o guard pega edge/EV ECOADO em prosa gerada, e
  // título/URL não são gerados. A UI rende só texto do título + href, cor warm (NUNCA
  // edge-* verde) → asserido firewall-limpo por leaksValue() sobre o HTML renderizado.
  sources?: Array<{ title: string; url: string }>;
  // Palpite gerado com o jogo rolando (#594): "palpite aos 63' (1–0)", do carimbo do set.
  // Ausente = palpite de antes do apito.
  liveLabel?: string;
  // ADR 0065: as etapas do run que gerou o palpite e o que cada uma encontrou ("Ver
  // raciocínio"). Ausente = set antigo ou gerado fora do HERO (sem botão).
  reasoning?: ReasoningStep[];
  // #683: "o que pesou" (headline.pick.weighed lido por Zod), só da superfície do dono
  // (HERO e "Ver raciocínio"; o /p apaga). Ausente = set antigo, palpite do v13/ao vivo,
  // decomposição recusada ou chamador sem os times.
  weighed?: PalpiteWeighedView;
};

// Insumos do mapper — tipos puros (sem importar @/lib/db pra não arrastar Drizzle pra
// camada de view). `headline` é o jsonb persistido; `probableScore` vem da linha
// exact_score (params); `outcome` é o resultado da liquidação (null = pendente).
// `dimensions` são as outras rows settleable já mapeadas (default []).
export type PalpiteHeadlineSource = {
  headline: PalpiteHeadline;
  probableScore: { home: number; away: number };
  outcome: PalpiteLineOutcome | null;
  dimensions?: PalpiteDimensionView[];
  // As colunas is_live/live_state do set (#594). Ausente = pré-jogo.
  live?: { isLive: boolean; liveState: unknown };
  // #683: nomes e siglas dos times (os do cabeçalho). Sem eles, nada de `weighed`.
  teams?: WeighedTeams;
};

/**
 * Mapeia a manchete persistida (headline jsonb + placar provável + outcome) pra
 * `PalpiteHeadlineView`. SÓ os campos da manchete cruzam — `sourcePredictionIds`
 * (proveniência interna) e qualquer número de valor ficam de fora. O badge vem do
 * settlement do exact_score ou null (pendente).
 */
export function toPalpiteHeadlineView(
  source: PalpiteHeadlineSource,
): PalpiteHeadlineView {
  const note = source.outcome ? voidNote(source.outcome.voidReason) : null;
  return {
    verdict: verdictWithoutBookmaker(source.headline.verdict),
    probableScore: {
      home: source.probableScore.home,
      away: source.probableScore.away,
    },
    confidence: source.headline.confidence,
    narrative: withoutBookmakers(source.headline.narrative),
    citedMarkets: source.headline.citedMarkets,
    badge: source.outcome ? settledResultState(source.outcome) : null,
    ...(note ? { voidNote: note } : {}),
    dimensions: source.dimensions ?? [],
    // #378: passthrough das fontes persistidas (undefined em sets pré-#377). NÃO derramamos
    // em prosa nem cruzamos pelo guard de valor — é tool output, renderizado verbatim como link.
    // Exceção: fonte que cita casa de apostas não aparece (#701).
    sources: visibleSources(source.headline.sources),
    ...(source.live?.isLive
      ? { liveLabel: livePalpiteLabel(readLiveStamp(source.live.liveState)) }
      : {}),
    ...reasoningField(source.headline.reasoning),
    ...weighedField(source),
  };
}

// Sets gravados antes do #701 podem citar o patrocínio no texto: sai a frase, fica o resto.
function withoutBookmakers(text: string): string {
  if (!namesBookmaker(text)) return text;
  return text
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !namesBookmaker(sentence))
    .join(" ");
}

// O veredito é uma frase só: sai o nome da casa, não a frase. Sobrou outro nome (raro): some.
function verdictWithoutBookmaker(verdict: string): string {
  return withoutBookmakerNames(verdict) ?? "Palpite da IA";
}

// Sets gravados antes do #701 podem ter "Brasileirão Betano" no título da fonte.
function visibleSources(
  sources: PalpiteHeadline["sources"],
): PalpiteHeadlineView["sources"] {
  const visible = sources?.filter(
    (s) => !namesBookmaker(s.title) && !namesBookmaker(s.url),
  );
  return visible && visible.length > 0 ? visible : undefined;
}

// jsonb sem schema no banco: o pick cru vai pelo Zod do view model.
function weighedField(source: PalpiteHeadlineSource): { weighed?: PalpiteWeighedView } {
  if (!source.teams) return {};
  const weighed = toWeighedView(source.headline.pick, source.teams, {
    newsCount: visibleSources(source.headline.sources)?.length ?? 0,
  });
  return weighed ? { weighed } : {};
}

// jsonb sem schema no banco: lê com a mesma validação do stream.
function reasoningField(raw: unknown): { reasoning?: ReasoningStep[] } {
  const reasoning = parseReasoning(raw);
  return reasoning ? { reasoning } : {};
}

// #354: mapeia as rows settleable de um set (EXCETO exact_score, que é a manchete) pras
// dimensões da ficha. label = o `text` da row (template FIXO, firewall-safe — NUNCA
// número de valor); badge = o outcome ou null (pendente). MESMO helper usado
// pelos dois call-sites (fresh + reload) → fresh == reload, sem glitch.
export function toDimensionViews(
  lines: PalpiteSetWithLines["palpites"],
  league: SupportedLeague,
): PalpiteDimensionView[] {
  return lines
    .filter((p) => p.type !== "exact_score" && p.settleable)
    .map((p) => ({
      label: p.text,
      badge: p.outcome
        ? settledResultState(p.outcome)
        : p.type === "cards" && !isCardsCovered(league)
          ? "fun"
          : null,
    }));
}

/**
 * Mapeia um `PalpiteSetWithLines` PERSISTIDO (do `getPalpiteSetsForMatch`) pra
 * `PalpiteHeadlineView`. Espelha VERBATIM a lógica inline do generate fresco em
 * `app/actions/predictions.ts` (a síntese), mas lê do set persistido em vez do
 * resultado em memória: pega a manchete (jsonb) + a linha `exact_score` (placar
 * provável em `params` + o `outcome` settled → badge) + as outras dimensões settleable.
 *
 * Retorna `null` quando a manchete é null (sets antigos pré-#353 do gerador MIX) OU
 * a linha `exact_score` não existe / não tem `params` válidos — o HERO trata o null
 * como "sem palpite ainda" (estado empty/CTA), nunca renderiza um palpite parcial.
 *
 * NARROW-not-cast (#354 / blocker §3.2): `params` é a union LARGA do jsonb e NÃO é
 * atribuível direto a `{home,away}`. Estreitamos via `ExactScoreParamsSchema.safeParse`
 * — params que não casam → manchete null (prefer-skip).
 */
export function toPalpiteHeadlineViewFromSet(
  set: PalpiteSetWithLines,
  opts: { league: SupportedLeague; teams?: WeighedTeams },
): PalpiteHeadlineView | null {
  const headline = set.palpiteSet.headline;
  const scoreLine = set.palpites.find((p) => p.type === "exact_score");
  if (!headline || !scoreLine?.params) return null;
  const ps = ExactScoreParamsSchema.safeParse(scoreLine.params);
  if (!ps.success) return null; // prefer-skip: params ruins → manchete null (HERO empty)
  return toPalpiteHeadlineView({
    headline,
    probableScore: ps.data,
    outcome: scoreLine.outcome,
    dimensions: toDimensionViews(set.palpites, opts.league),
    live: {
      isLive: set.palpiteSet.isLive,
      liveState: set.palpiteSet.liveState,
    },
    ...(opts.teams ? { teams: opts.teams } : {}),
  });
}

/**
 * Resumo do palpite pra linha de /jogos: veredito, placar provável e a narrativa. Vem
 * cru do banco (campos do jsonb da manchete + params da linha exact_score): placar com
 * forma inválida vira null (sem placar), confiança fora das três palavras vira null.
 */
export function toListPalpiteView(source: {
  id: string;
  verdict: string;
  narrative: string;
  confidence: string | null;
  probableScore: unknown;
}): ListPalpiteView {
  const score = ExactScoreParamsSchema.safeParse(source.probableScore);
  const confidence =
    source.confidence === "baixa" || source.confidence === "media" || source.confidence === "alta"
      ? source.confidence
      : null;
  return {
    id: source.id,
    verdict: verdictWithoutBookmaker(source.verdict),
    probableScore: score.success ? { home: score.data.home, away: score.data.away } : null,
    confidence,
    narrative: withoutBookmakers(source.narrative),
  };
}
