import { describe, expect, it } from "vitest";

import { decodeSegment, firstParams } from "@/lib/view/search-params";

describe("firstParams (#691)", () => {
  it("parâmetro repetido vale o primeiro; ausente segue ausente", () => {
    expect(firstParams({ back: ["/jogos?q=a", "/x"], aba: "dados", q: undefined })).toEqual({
      back: "/jogos?q=a",
      aba: "dados",
    });
  });

  it("tira o caractere nulo, que o Postgres recusa", () => {
    expect(firstParams({ team: "Fla\u0000mengo", q: "\u0000" })).toEqual({
      team: "Flamengo",
      q: "",
    });
  });
});

describe("decodeSegment (#691)", () => {
  it("decodifica o nome do time; malformado ou com nulo vira null", () => {
    expect(decodeSegment("S%C3%A3o%20Paulo")).toBe("São Paulo");
    expect(decodeSegment("%E0%A4%A")).toBeNull();
    expect(decodeSegment("%00")).toBeNull();
  });
});
