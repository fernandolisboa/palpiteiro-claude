import { getDescriptor } from "@/lib/odds/market-descriptor";

import { isCodeJevMarket } from "./engine/code-jev";
import type { AnalysisEngine } from "./engine/analysis-engine";
import { getCartridge } from "./markets/registry";

// Quantas análises do limite do dia um "Analisar com IA" usa (#492/#512). As MESMAS
// funções cobram (analyzeBestBet) e escrevem o custo na tela (lista de jogos e
// /como-usar, #701): o anunciado não descola do cobrado. Módulo sem o pipeline de IA,
// pra a lista poder importar.

// Teto de chamadas de LLM por run (custo: cada predict() é dinheiro real). 7 = o
// maior conjunto de hoje: admin no Brasileirão (over/under, 1X2, btts, dupla chance,
// placar exato, artilheiro, assistência). Com 6, `capCandidates` cortava a dupla
// chance (última na ordem alfabética) em silêncio. Usuário comum vê ≤4 (graduados);
// um mercado novo acima disso ainda nunca derruba um Tier-1 sob o cap. Pinado por teste.
export const MAX_FANOUT_MARKETS = 7;

export type FanOutMarket = { marketKey: string; extraLines: boolean };

/**
 * Aplica o cap retendo SEMPRE os mercados Tier-1 (cobertura universal:
 * `descriptor.coveredLeagues === undefined` — over/under + 1X2). Data-driven (sem
 * literal de mercado): se um 5º mercado for graduado/coberto no futuro e estourar o
 * cap, o slice determina que NUNCA derrube over/under-2.5 ou 1X2 (regressão de
 * paridade). Quando `candidates.length <= max` retorna como-está (ordem
 * determinística de `marketsForAudience` preservada — base de ordenação da view).
 */
export function capCandidates<T extends { key: string }>(
  candidates: T[],
  max: number,
): T[] {
  if (candidates.length <= max) return candidates;
  const isTier1 = (key: string): boolean => {
    const d = getDescriptor(key);
    return d !== undefined && d.coveredLeagues === undefined;
  };
  const tier1 = candidates.filter((c) => isTier1(c.key));
  const rest = candidates.filter((c) => !isTier1(c.key));
  return [...tier1, ...rest].slice(0, max);
}

// Resolve extraLines pra UM mercado, sem reler a flag (vem por parâmetro). Descriptor-driven, SEM literal de
// mercado: getCartridge(extraLines) devolve a variante onde existir (over_under→v3),
// `candidateLines` a distingue da base, `coveredLeagues` restringe às ligas validadas.
export function resolveExtraLines(
  marketKey: string,
  league: string,
  flagEnabled: boolean,
): boolean {
  const d = getCartridge(marketKey, { extraLines: flagEnabled }).descriptor;
  return (
    flagEnabled &&
    d.candidateLines !== undefined &&
    (d.coveredLeagues === undefined ||
      d.coveredLeagues.some((l) => l === league))
  );
}

/**
 * Mercado que o motor code_jev decide em código (partition precificável pela
 * matriz de placar), no cartucho EFETIVO (extraLines). Os demais (placar exato,
 * scorer, assist) seguem no caminho LLM, uma chamada paga cada.
 */
export function isCodeJevFanOutMarket(m: FanOutMarket): boolean {
  return isCodeJevMarket(
    getCartridge(m.marketKey, { extraLines: m.extraLines }).descriptor,
  );
}

/**
 * Unidades de cobrança de rate-limit (1 slot = 1 chamada paga, #492/#512; a 2ª
 * tentativa da narração reprovada pela nossa conferência não conta, #669): cada
 * item é a própria unidade, exceto os `grouped`, que formam UMA unidade na posição
 * do 1º deles (ordem preservada). Sem agrupados = um item por unidade (o fan-out
 * de hoje).
 */
export function groupSlotUnits<T>(
  items: readonly T[],
  grouped: (item: T) => boolean,
): T[][] {
  const units: T[][] = [];
  let group: T[] | null = null;
  for (const item of items) {
    if (!grouped(item)) {
      units.push([item]);
    } else if (group) {
      group.push(item);
    } else {
      group = [item];
      units.push(group);
    }
  }
  return units;
}


/** Os mercados do run (audiência ∩ liga, já com o teto) em unidades de cobrança. */
export function fanOutSlotUnits(
  markets: readonly FanOutMarket[],
  engine: AnalysisEngine,
): FanOutMarket[][] {
  return groupSlotUnits(
    markets,
    engine === "code_jev" ? isCodeJevFanOutMarket : () => false,
  );
}

/**
 * Unidades que um "Analisar com IA" de pré-jogo usa nesta liga. No code_jev, jogo sem base
 * pro modelo (nem ratings nem tabela) cai no LLM mercado a mercado e cobra 1 de cada: só
 * dá pra saber no meio do run, por isso o texto diz "em geral".
 */
export function analysisUnitsFor(opts: {
  // audiência ∩ cobertura da liga
  markets: readonly { key: string }[];
  league: string;
  engine: AnalysisEngine;
  extraLines: boolean;
}): number {
  const markets = capCandidates([...opts.markets], MAX_FANOUT_MARKETS).map((c) => ({
    marketKey: c.key,
    extraLines: resolveExtraLines(c.key, opts.league, opts.extraLines),
  }));
  return fanOutSlotUnits(markets, opts.engine).length;
}
