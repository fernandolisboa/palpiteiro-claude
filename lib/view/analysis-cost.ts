// "Quanto isso gasta do meu limite?" (#701), num texto só pra lista, o menu do celular e
// o /como-usar. `units` vem da mesma conta da cobrança (lib/ai/analysis-units.ts);
// ausente = não deu pra ler, então sem número.
export function analysisCostPhrase(units: number | undefined): string {
  if (units === undefined) return "usa análises do seu limite do dia";
  if (units === 1) return "usa 1 análise do seu limite do dia";
  // "Até": mercado que nem chega à IA (sem odd, prazo) não gasta a parte dele.
  return `usa até ${units} análises do seu limite do dia`;
}
