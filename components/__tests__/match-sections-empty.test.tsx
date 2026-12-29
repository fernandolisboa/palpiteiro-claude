import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const provider = {
  getTeamForm: vi.fn(),
  getH2H: vi.fn(),
  getStandings: vi.fn(),
  getInjuriesByFixture: vi.fn(),
  getLineups: vi.fn(),
};
vi.mock("@/lib/providers/sports-data", () => ({ getSportsDataProvider: () => provider }));

import { MatchSections } from "@/components/match-sections";
import { MatchAuxiliarySections } from "@/components/match-sections-auxiliary";
import { SportsDataUnsupportedError, type FixtureRef } from "@/lib/providers/sports-data/types";

const REF: FixtureRef = {
  league: "brasileirao_a",
  kickoffAt: "2026-10-20T22:00:00.000Z",
  homeTeam: "Flamengo",
  awayTeam: "Palmeiras",
};

const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
// O MatchCollapsible é um Card com um botão de abrir/fechar.
const collapsibles = (h: string) => (h.match(/data-slot="card"/g) ?? []).length;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  provider.getTeamForm.mockResolvedValue([]);
  provider.getH2H.mockResolvedValue([]);
  provider.getStandings.mockResolvedValue(undefined);
  provider.getInjuriesByFixture.mockRejectedValue(new SportsDataUnsupportedError("sem lesões", "stub", "getInjuriesByFixture"));
  provider.getLineups.mockResolvedValue(undefined);
});

describe("aba Dados compacta (#576)", () => {
  it("sem dado: cada bloco vira uma linha com título e motivo, sem cartão", async () => {
    const h =
      renderToStaticMarkup(await MatchSections({ fixtureRef: REF, leagueKey: "bsa" })) +
      renderToStaticMarkup(await MatchAuxiliarySections({ fixtureRef: REF }));
    const t = text(h);
    expect(collapsibles(h)).toBe(0);
    for (const [title, reason] of [
      ["Partidas recentes", "sem jogos recentes"],
      ["Confrontos diretos (H2H)", "nenhum confronto recente"],
      ["Classificação · Brasileirão", "classificação indisponível"],
      ["Lesões e suspensões", "dados indisponíveis"],
      ["Escalações", "ainda não divulgadas"],
    ]) {
      expect(t).toContain(`${title} ${reason}`);
    }
  });

  it("desfalques disponíveis e zerados: 'nenhuma baixa reportada'", async () => {
    provider.getInjuriesByFixture.mockResolvedValue({ home: [], away: [] });
    const t = text(renderToStaticMarkup(await MatchAuxiliarySections({ fixtureRef: REF })));
    expect(t).toContain("Lesões e suspensões nenhuma baixa reportada");
  });

  it("com dado: o bloco fica no MatchCollapsible de sempre", async () => {
    provider.getInjuriesByFixture.mockResolvedValue({
      home: [{ player: { name: "Pedro" }, type: "injury", status: "injured" }],
      away: [],
    });
    provider.getLineups.mockResolvedValue({
      home: { team: "Flamengo", starters: [{ name: "Rossi" }] },
      away: { team: "Palmeiras", starters: [{ name: "Weverton" }] },
    });
    const h = renderToStaticMarkup(await MatchAuxiliarySections({ fixtureRef: REF }));
    expect(collapsibles(h)).toBe(2);
    expect(text(h)).toContain("1 baixa");
    expect(text(h)).toContain("divulgadas");
  });

  // Busca que falhou não é "o time não jogou" nem "ainda não divulgaram" (achado 25).
  it("falha na busca: diz que não carregou, sem afirmar que não existe", async () => {
    for (const fn of Object.values(provider)) fn.mockRejectedValue(new Error("timeout"));
    const t = text(
      renderToStaticMarkup(await MatchSections({ fixtureRef: REF, leagueKey: "bsa" })) +
        renderToStaticMarkup(await MatchAuxiliarySections({ fixtureRef: REF })),
    );
    for (const title of [
      "Partidas recentes",
      "Confrontos diretos (H2H)",
      "Classificação · Brasileirão",
      "Lesões e suspensões",
      "Escalações",
    ]) {
      expect(t).toContain(`${title} não deu pra carregar agora`);
    }
    expect(t).not.toMatch(/sem jogos recentes|nenhum confronto|ainda não divulgadas/);
  });

  it("falha em um time só: o outro aparece e o que falhou não vira 'sem histórico'", async () => {
    provider.getTeamForm.mockImplementation(async (team: string) => {
      if (team === "Palmeiras") throw new Error("timeout");
      return [
        {
          externalId: "1",
          league: "brasileirao_a",
          kickoffAt: "2026-10-01T22:00:00.000Z",
          homeTeam: "Flamengo",
          awayTeam: "Santos",
          score: { home: 2, away: 0 },
          status: "finished",
        },
      ];
    });
    const t = text(
      renderToStaticMarkup(await MatchSections({ fixtureRef: REF, leagueKey: "bsa" })),
    );
    expect(t).toContain("Palmeiras não deu pra carregar agora");
    expect(t).not.toContain("sem histórico");
  });

  it("um confronto só: singular", async () => {
    provider.getH2H.mockResolvedValue([
      {
        date: "2026-05-01T22:00:00.000Z",
        homeTeam: "Flamengo",
        awayTeam: "Palmeiras",
        score: { home: 1, away: 0 },
      },
    ]);
    const t = text(
      renderToStaticMarkup(await MatchSections({ fixtureRef: REF, leagueKey: "bsa" })),
    );
    expect(t).toContain("1 jogo ");
    expect(t).toContain("último confronto");
  });
});
