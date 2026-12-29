import { SportsDataUnsupportedError } from "@/lib/providers/sports-data/types";

/**
 * Resultado da busca de um bloco da aba Dados. `reason` só existe quando a busca NÃO
 * respondeu: vazio com `reason` nulo é o fornecedor dizendo que não tem nada, e só aí a
 * tela pode afirmar "sem jogos recentes" ou "ainda não divulgadas".
 */
export type SectionLoad<T> = { data: T; reason: string | null };

export async function loadSection<T>(
  fetch: () => Promise<T>,
  empty: T,
  onError: (err: unknown) => void,
): Promise<SectionLoad<T>> {
  try {
    return { data: await fetch(), reason: null };
  } catch (err) {
    if (err instanceof SportsDataUnsupportedError) {
      return { data: empty, reason: "dados indisponíveis" };
    }
    onError(err);
    return { data: empty, reason: "não deu pra carregar agora" };
  }
}
