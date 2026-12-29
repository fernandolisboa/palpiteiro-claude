// "Quanto isso gasta do meu limite?" (#701), num texto só pra lista, o menu do celular e
// o /como-usar. `units` vem da mesma conta da cobrança (lib/ai/analysis-units.ts);
// ausente = não deu pra ler, então sem número.
export function analysisCostPhrase(units: number | undefined): string {
  if (units === undefined) return "usa análises do seu limite do dia";
  // "Em geral": sem base pro modelo do jogo, a IA decide cada mercado e cada um conta uma
  // análise; e mercado que nem chega à IA (sem odd, prazo) não gasta a dele.
  return `em geral usa ${units} ${units === 1 ? "análise" : "análises"} do seu limite do dia`;
}
