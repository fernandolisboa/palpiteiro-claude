// Guardas de LINGUAGEM compartilhadas pelas portas de IA fora do predict (ADR 0063 e
// 0073): mandar apostar, prometer resultado, citar casa de apostas ou link, falar de
// aposta. Só regex e funções puras; quem usa decide o que fazer com o acerto. Movidas
// de lib/ai/bet-slip-explain/fidelity.ts e lib/ai/user-palpite/fidelity.ts (os dois
// módulos reexportam/importam daqui); BOOKMAKER_NAME_RE foi ampliado depois.

// Mandar apostar ou mexer na aposta. Lookarounds de letra: o \b do JS não enxerga
// letra acentuada.
// "Recomendação" e "recomendado pelas bandas" descrevem; só a forma ativa sem "não"
// antes é ordem.
export const IMPERATIVE_RE =
  /(?<![\p{L}\d])(?:aposte|apostem|apostaria|v[áa]\s+de|vai\s+de|vamos\s+de|entre\s+n[oa]s?|entre\s+nessa|coloque|aumente|diminua|reduza|dobre|troque|aproveite|jogue|pegue|sugiro|deveria\s+apostar|vale\s+apostar)(?![\p{L}\d])|(?<!n[ãa]o\s)(?<![\p{L}\d])(?:recomendo|recomendamos|recomenda-se|recomendaria|recomende|recomendem)(?![\p{L}\d])/iu;
// Promessa. "garantid*" só conta fora de negação: "isso não é uma vantagem garantida"
// é o aviso do backtest (a negação vale pra oração inteira).
export const PROMISE_RE =
  /(?<![\p{L}\d])(?:lucro\s+certo|dinheiro\s+f[áa]cil|imperd[íi]vel|aposta\s+certa|com\s+certeza|sem\s+risco)(?![\p{L}\d])/iu;
const GUARANTEE_RE = /(?<![\p{L}\d])garantid\p{L}*/giu;
const NEGATION_RE =
  /(?<![\p{L}\d])(?:n[ãa]o|nada|nenhum\p{L}*|nunca|sem)(?![\p{L}\d])/iu;

/** "garantid*" fora de uma oração negada. */
export function promisesGuarantee(text: string): boolean {
  for (const m of text.matchAll(GUARANTEE_RE)) {
    const before = text.slice(0, m.index);
    const clause = before.slice(
      Math.max(
        ...[".", "!", "?", ";", "\n"].map((c) => before.lastIndexOf(c))
      ) + 1
    );
    if (!NEGATION_RE.test(clause)) return true;
  }
  return false;
}

// Casas de apostas: as licenciadas mais citadas no Brasil e a forma genérica de marca
// "<algo>bet" (Pixbet, 1xbet, Estrelabet), menos nome de gente e de lugar (Nisbet). "bet" sozinho não entra aqui (cada porta
// decide; o painel do azarão barra pelo regex do voice-firewall). Lookarounds de letra
// e dígito: o \b do JS não enxerga letra acentuada.
export const BOOKMAKER_NAME_RE =
  /(?<![\p{L}\d])(?:betano|bet365|bet\s?nacional|betfair|betsson|betway|betmgm|betboo|betwarrior|pinnacle|sportingbet|superbet|novibet|kto|pixbet|esportes\s*da\s*sorte|estrela\s*bet|galera\s*\.?\s*bet|rei\s*do\s*pitaco|parimatch|bwin|brazino(?:\s?777)?|betclic|betmotion|rivalo|(?!(?:nisbet|tibet|elisabet|lisbet)(?![\p{L}\d]))[\p{L}\d]+bet)(?![\p{L}\d])/iu;
export const HOUSE_RE =
  /casas?\s+de\s+apostas?|(?:odds?|margem)\s+da\s+(?:sua\s+)?casa/iu;

/**
 * O texto (ou link) cita casa de apostas, por marca ou por "casa de apostas". Regra do
 * produto: nenhum nome de casa chega à tela (#571), inclusive o patrocínio na notícia
 * ("Brasileirão Betano").
 */
export function namesBookmaker(text: string): boolean {
  // Hífen vira espaço: em link o nome vem como "esportes-da-sorte".
  const t = text.replace(/[-_]+/g, " ");
  return BOOKMAKER_NAME_RE.test(t) || HOUSE_RE.test(t) || LOOSE_BOOKMAKER_RE.test(t);
}

// O que a regex de marca não pega: "bet" solto ("Vai de Bet", "7K Bet", "Luva.bet"),
// marca que começa por "bet" e o patrocínio colado numa hashtag ("#BrasileirãoBetano").
// "Stake" e "Blaze" ficam só aqui: "stake" é palavra normal na explicação da aposta, que
// usa a BOOKMAKER_NAME_RE. Sem `bet\p{L}+` genérico: Beto, Betim e Betinho são nomes de gente e de lugar.
const LOOSE_BOOKMAKER_RE =
  /(?<![\p{L}\d])bets?(?![\p{L}\d])|(?<![\p{L}\d])bet(?:\d[\p{L}\d]*|boom|esporte|fast|vip|pix\d*|sul)(?![\p{L}\d])|betano|superbet|esportes\s*da\s*sorte|rei\s*do\s*pitaco|brazino|(?<![\p{L}\d])(?:blaze|stake)(?![\p{L}\d])/iu;

/**
 * Nome do estádio sem o patrocínio de casa de apostas: "Casa de Apostas Arena Fonte
 * Nova" vira "Arena Fonte Nova". O nome vai pros prompts e pra página do jogo.
 */
export function stadiumWithoutSponsor(name: string | null | undefined): string | undefined {
  return name ? withoutBookmakerNames(name) : undefined;
}

/** O texto sem as marcas de casa de apostas; undefined = não sobrou nada limpo. */
export function withoutBookmakerNames(name: string): string | undefined {
  if (!namesBookmaker(name)) return name;
  const clean = name
    .replace(new RegExp(HOUSE_RE.source, "giu"), " ")
    .replace(new RegExp(BOOKMAKER_NAME_RE.source, "giu"), " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-–,]+|[\s\-–,]+$/g, "");
  return clean === "" || namesBookmaker(clean) ? undefined : clean;
}

export const URL_RE = /https?:\/\/|www\.|\.com\b|\.bet\b/iu;

// Mandar apostar (ou falar de aposta) não cabe numa leitura de probabilidade. Lookarounds
// de letra: o \b do JS não enxerga letra acentuada.
export const BET_LANGUAGE_RE =
  /(?<![\p{L}\d])(?:apost\p{L}*|v[áa]\s+de|vai\s+de|vamos\s+de|entr[ae]\s+n[oa]s?\s+(?:over|under|mercado))(?![\p{L}\d])/iu;
