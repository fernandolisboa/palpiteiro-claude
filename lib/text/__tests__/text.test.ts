import { describe, expect, it } from "vitest";

import { plural } from "@/lib/text/plural";
import { forTeam, inTeam, ofTeam, theTeam, theTeamCap } from "@/lib/text/team-article";

describe("artigo do time", () => {
  it.each([
    ["Chapecoense", "da Chapecoense"],
    ["Chapecoense AF", "da Chapecoense AF"],
    ["AA Ponte Preta", "da AA Ponte Preta"],
    ["Juventus FC", "da Juventus FC"],
    ["AS Roma", "da AS Roma"],
    ["Inter de Milão", "da Inter de Milão"],
    ["Real Sociedad", "da Real Sociedad"],
    ["Coreia do Sul", "da Coreia do Sul"],
    ["França", "da França"],
    ["Brasil", "do Brasil"],
    ["Flamengo", "do Flamengo"],
    ["Internacional", "do Internacional"],
    ["Juventude", "do Juventude"],
    ["Romario FC", "do Romario FC"],
    ["Real Madrid", "do Real Madrid"],
  ])("%s", (team, expected) => {
    expect(ofTeam(team)).toBe(expected);
  });

  it("as outras contrações seguem o mesmo gênero", () => {
    const all = (t: string) => [theTeam(t), theTeamCap(t), inTeam(t), forTeam(t)];
    expect(all("Chapecoense")).toEqual([
      "a Chapecoense",
      "A Chapecoense",
      "na Chapecoense",
      "pra Chapecoense",
    ]);
    expect(all("Santos")).toEqual(["o Santos", "O Santos", "no Santos", "pro Santos"]);
  });
});

describe("plural", () => {
  it("1 no singular; 0 e 2+ no plural", () => {
    expect([0, 1, 2].map((n) => plural(n, "jogo"))).toEqual(["0 jogos", "1 jogo", "2 jogos"]);
    expect(plural(3, "predição", "predições")).toBe("3 predições");
  });
});
