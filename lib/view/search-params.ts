/** Query string como o Next entrega: um parâmetro repetido (`?q=a&q=b`) vira lista. */
export type RawSearchParams<K extends string> = {
  [P in K]?: string | string[];
};

// O Postgres recusa o caractere nulo em texto, e a página cairia na tela de erro.
const NUL = /\u0000/g;

/**
 * O primeiro valor de cada parâmetro, sem caracteres nulos. As páginas leem a URL por
 * aqui: link repetido ou malformado tem que abrir a página, não derrubá-la.
 */
export function firstParams<K extends string>(
  raw: RawSearchParams<K>,
): { [P in K]?: string } {
  const out: { [P in K]?: string } = {};
  for (const key of Object.keys(raw) as K[]) {
    const value: string | string[] | undefined = raw[key];
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) out[key] = first.replace(NUL, "");
  }
  return out;
}

/** Segmento de rota decodificado, ou null se malformado (`%E0`) ou com nulo (`%00`). */
export function decodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.includes("\u0000") ? null : decoded;
  } catch {
    return null;
  }
}
