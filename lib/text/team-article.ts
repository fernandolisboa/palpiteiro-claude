// Artigo do nome do time em português: "do Flamengo", mas "da Chapecoense" e "da
// Juventus". Masculino é a regra; aqui ficam só as exceções, pelo nome curto ou pelo do
// banco. Puro, sem import: a tela, o "Ver raciocínio" e o narrador usam o mesmo.

const FEMININE =
  /\b(chapecoense|ponte preta|portuguesa|juventus|atalanta|roma|lazio|fiorentina|udinese|cremonese|salernitana|sampdoria|internazionale|inter de milao|real sociedad|ldu|universidad)\b/;

function isFeminine(team: string): boolean {
  return FEMININE.test(
    team
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase(),
  );
}

const withWord = (masculine: string, feminine: string) => (team: string) =>
  `${isFeminine(team) ? feminine : masculine} ${team}`;

/** "o Flamengo" / "a Chapecoense". */
export const theTeam = withWord("o", "a");
/** O mesmo no começo da frase: "O Flamengo" / "A Chapecoense". */
export const theTeamCap = withWord("O", "A");
/** "do Flamengo" / "da Chapecoense". */
export const ofTeam = withWord("do", "da");
/** "no Flamengo" / "na Chapecoense". */
export const inTeam = withWord("no", "na");
/** "pro Flamengo" / "pra Chapecoense". */
export const forTeam = withWord("pro", "pra");
