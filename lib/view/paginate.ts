// Paginação por página numerada (#577, tabela do Desempenho). Pura: a página vem crua
// da URL (`?page=`); inválida ou menor que 1 → 1; maior que o total → a última.

export type Page<T> = {
  items: T[];
  page: number;
  pageCount: number;
  total: number;
};

export function paginate<T>(
  items: readonly T[],
  rawPage: string | undefined,
  pageSize = 25,
): Page<T> {
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = clampPage(rawPage, pageCount);
  const start = (page - 1) * pageSize;
  return { items: items.slice(start, start + pageSize), page, pageCount, total };
}

function clampPage(rawPage: string | undefined, pageCount: number): number {
  const parsed = rawPage !== undefined && /^\d+$/.test(rawPage) ? Number(rawPage) : 1;
  return Math.min(Math.max(1, parsed), pageCount);
}

/**
 * Como `paginate`, sem partir um grupo entre duas páginas (as análises do mesmo jogo).
 * Itens do grupo precisam vir juntos. A página fecha antes do grupo que passaria do
 * tamanho; um grupo maior que a página ocupa uma sozinho.
 */
export function paginateGroups<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  rawPage: string | undefined,
  pageSize = 25,
): Page<T> {
  const groups: T[][] = [];
  items.forEach((item, i) => {
    if (i > 0 && keyOf(items[i - 1]) === keyOf(item)) groups[groups.length - 1].push(item);
    else groups.push([item]);
  });
  const pages: T[][] = [[]];
  for (const group of groups) {
    const last = pages[pages.length - 1];
    if (last.length > 0 && last.length + group.length > pageSize) pages.push([...group]);
    else last.push(...group);
  }
  const page = clampPage(rawPage, pages.length);
  return { items: pages[page - 1], page, pageCount: pages.length, total: items.length };
}
