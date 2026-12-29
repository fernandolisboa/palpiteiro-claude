import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { PredictionsTable } from "@/components/dashboard/predictions-table";
import type { PredictionRowView } from "@/lib/view/dashboard";

const ROW: PredictionRowView = {
  id: "p-1",
  matchId: "m-1",
  home: "Atlético-MG",
  away: "Juventude",
  title: "Club Atlético Mineiro × Esporte Clube Juventude",
  league: "bsa",
  when: "hoje, 16:00",
  rec: "Mais de 2,5",
  recKind: "over",
  market: "Total de gols",
  odd: "1,92",
  edge: "+7,3 pontos",
  confidence: "58%",
  status: "pending",
  profit: null,
  profitUnits: null,
  matchTotal: null,
};

describe("PredictionsTable — nome do jogo (#574 linha 8)", () => {
  it("o link do jogo trunca, mostra o nome curto e leva o oficial no title (#578)", () => {
    const html = renderToStaticMarkup(<PredictionsTable rows={[ROW]} />);
    const link = html.match(/<a [^>]*href="\/dashboard\/p-1"[^>]*>/)?.[0] ?? "";
    expect(link).toContain("truncate");
    expect(link).toContain("block");
    expect(link).toContain('title="Club Atlético Mineiro × Esporte Clube Juventude"');
    expect(html).toContain("Atlético-MG × Juventude");
  });
});

describe("PredictionsTable — selo de status (ADR 0056)", () => {
  it.each([
    ["pending", "Em aberto"],
    ["won", "Acertou"],
    ["lost", "Errou"],
  ] as const)("%s → ResultBadge com %s", (status, word) => {
    const html = renderToStaticMarkup(
      <PredictionsTable rows={[{ ...ROW, status, profit: status === "pending" ? null : "+0,92 u" }]} />,
    );
    expect(html).toContain(`data-result="${status}"`);
    expect(html).toContain(`>${word}</span>`);
  });
});

describe("PredictionsTable — linha sem aposta", () => {
  it.each(["void", "pending"] as const)("pass (%s) mostra traço neutro, sem selo de resultado", (status) => {
    const html = renderToStaticMarkup(
      <PredictionsTable rows={[{ ...ROW, rec: "Sem aposta", recKind: "pass", status, profit: null }]} />,
    );
    expect(html).not.toContain("data-result=");
    expect(html).not.toContain("Anulada");
    expect(html).toContain('<span class="text-meta text-muted-foreground">—</span>');
  });
});

describe("PredictionsTable — cor da recomendação pelo recKind (ADR 0056)", () => {
  it.each([
    ["over", "Mais de 2,5", "text-edge-fg"],
    ["under", "Menos de 2,5", "text-accent-fg"],
    ["pass", "Sem aposta", "text-muted-foreground"],
    ["other", "Casa", "text-foreground"],
  ] as const)("%s → %s com %s", (recKind, rec, cls) => {
    const html = renderToStaticMarkup(<PredictionsTable rows={[{ ...ROW, rec, recKind }]} />);
    expect(html).toMatch(new RegExp(`class="text-meta font-medium ${cls}">${rec}<`));
  });

  it("cabeçalho 'vantagem' alinhado à direita e a célula sem 'pp'", () => {
    const html = renderToStaticMarkup(<PredictionsTable rows={[ROW]} />);
    expect(html).toMatch(/<th[^>]*text-right[^>]*>vantagem<\/th>/);
    expect(html).toContain(">+7,3 pontos<");
    expect(html).not.toContain("pp<");
  });
});

describe("PredictionsTable — cartão por jogo no celular", () => {
  const cards = (rows: PredictionRowView[]) =>
    renderToStaticMarkup(<PredictionsTable rows={rows} />).split("lg:hidden")[1];

  it("junta os mercados do mesmo jogo, cada um com resultado, lucro e link", () => {
    const matchTotal = { text: "-0,08 u", tone: "negative" } as const;
    const html = cards([
      { ...ROW, matchTotal, status: "won", profit: "+0,92 u", profitUnits: 0.92 },
      { ...ROW, id: "p-2", market: "Ambas marcam", rec: "Sim", recKind: "other", status: "lost", profit: "-1,00 u", profitUnits: -1 },
      { ...ROW, id: "p-3", matchId: "m-2", home: "Santos", away: "Bahia" },
    ]);
    expect(html.match(/Atlético-MG × Juventude/g)).toHaveLength(1);
    expect(html).toContain("Santos × Bahia");
    expect(html).toContain('href="/dashboard/p-1"');
    expect(html).toContain('href="/dashboard/p-2"');
    expect(html).toContain('data-result="won"');
    expect(html).toContain('data-result="lost"');
    expect(html).toContain("+0,92 u");
    expect(html).toContain("-1,00 u");
    expect(html).toContain("-0,08 u");
  });

  it("sem aposta não ganha selo nem lucro", () => {
    const html = cards([
      { ...ROW, rec: "Sem aposta", recKind: "pass", status: "void", profit: "+0,00 u", profitUnits: 0 },
    ]);
    expect(html).toContain("Sem aposta");
    expect(html).not.toContain("data-result=");
    expect(html).not.toContain("0,00 u");
  });
});
