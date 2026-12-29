import { describe, expect, it } from "vitest";

import {
  linkSentHref,
  safeCallbackPath,
  signInHref,
} from "@/lib/auth/callback-path";

describe("safeCallbackPath (#689)", () => {
  it.each([
    ["/match/m1?back=%2Fjogos", "/match/m1?back=%2Fjogos"],
    ["https://palpiteiro.live/dashboard?x=1", "/dashboard?x=1"],
    ["/time/S%C3%A3o%20Paulo", "/time/S%C3%A3o%20Paulo"],
    [["/apostas", "/x"], "/apostas"],
  ])("%j → %s", (raw, path) => {
    expect(safeCallbackPath(raw)).toBe(path);
  });

  it.each([
    undefined,
    null,
    "",
    "/",
    "/signin",
    "/signin?error=x",
    "/signin/",
    "/signin/?error=x",
    "/api/",
    "/api/auth/signout",
    "javascript:alert(1)",
    "//evil.com",
    "/\\evil.com",
    "https://evil.com",
    "https://evil.com//evil.com/x",
    "https://x/\\evil.com",
    "/%2e%2e//evil.com",
    "http://[",
  ])("%j → /jogos", (raw) => {
    expect(safeCallbackPath(raw)).toBe("/jogos");
  });

  it("nunca devolve outra origem", () => {
    const path = safeCallbackPath("https://evil.com/match/1");
    expect(new URL(path, "https://palpiteiro.live").origin).toBe(
      "https://palpiteiro.live",
    );
  });
});

describe("signInHref / linkSentHref", () => {
  it("levam a página pedida e omitem a home", () => {
    expect(signInHref("/jogos")).toBe("/signin");
    expect(signInHref("/match/1?a=b")).toBe(
      "/signin?callbackUrl=%2Fmatch%2F1%3Fa%3Db",
    );
    expect(linkSentHref("/jogos")).toBe("/signin?type=email");
    expect(linkSentHref("/apostas")).toBe(
      "/signin?type=email&callbackUrl=%2Fapostas",
    );
  });
});
