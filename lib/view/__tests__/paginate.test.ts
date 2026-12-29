import { describe, expect, it } from "vitest";

import { paginateGroups } from "@/lib/view/paginate";

const items = Array.from({ length: 60 }, (_, i) => i);

describe("paginateGroups com um item por grupo", () => {
  it("vazio: uma página, sem itens", () => {
    expect(paginateGroups([], String, undefined)).toEqual({ items: [], page: 1, pageCount: 1, total: 0 });
    expect(paginateGroups([], String, "3")).toEqual({ items: [], page: 1, pageCount: 1, total: 0 });
  });

  it("primeira página por padrão, 25 por página", () => {
    const p = paginateGroups(items, String, undefined);
    expect(p.items).toEqual(items.slice(0, 25));
    expect(p).toMatchObject({ page: 1, pageCount: 3, total: 60 });
  });

  it.each(["0", "-1", "abc", "NaN", "1.5", ""])("página inválida %j → 1", (raw) => {
    expect(paginateGroups(items, String, raw).page).toBe(1);
  });

  it("última página traz o resto", () => {
    const p = paginateGroups(items, String, "3");
    expect(p.items).toEqual(items.slice(50));
    expect(p.page).toBe(3);
  });

  it("além da última → a última", () => {
    expect(paginateGroups(items, String, "99").page).toBe(3);
  });

  it("tamanho de página próprio", () => {
    expect(paginateGroups(items, String, "2", 10).items).toEqual(items.slice(10, 20));
    expect(paginateGroups(items, String, "2", 10).pageCount).toBe(6);
  });
});

describe("paginateGroups", () => {
  const key = (s: string) => s[0];

  it("não parte um jogo entre duas páginas", () => {
    const rows = ["a1", "a2", "b1", "b2", "b3", "c1"];
    expect(paginateGroups(rows, key, undefined, 4)).toEqual({
      items: ["a1", "a2"],
      page: 1,
      pageCount: 2,
      total: 6,
    });
    expect(paginateGroups(rows, key, "2", 4).items).toEqual(["b1", "b2", "b3", "c1"]);
  });

  it("grupo maior que a página ocupa uma sozinho; página inválida cai na borda", () => {
    const rows = ["a1", "a2", "a3", "b1"];
    expect(paginateGroups(rows, key, "x", 2).items).toEqual(["a1", "a2", "a3"]);
    expect(paginateGroups(rows, key, "99", 2).items).toEqual(["b1"]);
    expect(paginateGroups([], key, undefined, 2)).toEqual({ items: [], page: 1, pageCount: 1, total: 0 });
  });
});
