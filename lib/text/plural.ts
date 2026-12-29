/** "1 jogo", "2 jogos", "0 jogos". O plural é o singular + "s" quando não vem dito. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
