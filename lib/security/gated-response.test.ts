import type { NextAuthRequest } from "next-auth";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { CSP_HEADER } from "@/lib/security/csp";
import {
  gatedResponse,
  isLandingPath,
  landingResponse,
} from "@/lib/security/gated-response";

function req(url: string, authed: boolean): NextAuthRequest {
  const r = new NextRequest(url) as NextAuthRequest;
  r.auth = authed
    ? { user: { id: "u1", role: "user" }, expires: "2099-01-01T00:00:00.000Z" }
    : null;
  return r;
}

describe("gatedResponse", () => {
  it("sem sessão → 307 pro /signin com o caminho pedido no callbackUrl", () => {
    const res = gatedResponse(req("https://palpiteiro.live/jogos?error=x&q=1", false));
    expect(res.status).toBe(307);
    const loc = new URL(res.headers.get("location") ?? "");
    expect(loc.pathname).toBe("/signin");
    expect(loc.searchParams.get("callbackUrl")).toBe("/jogos?error=x&q=1");
    // A query da página pedida não vaza solta pro /signin (#689): viraria erro de login.
    expect([...loc.searchParams.keys()]).toEqual(["callbackUrl"]);
    expect(res.headers.get(CSP_HEADER)).toBeNull();
  });

  it("com sessão → segue, com CSP de nonce na response E repassada na request", () => {
    const res = gatedResponse(req("https://palpiteiro.live/jogos", true));
    expect(res.status).toBe(200);
    const csp = res.headers.get(CSP_HEADER) ?? "";
    expect(csp).toMatch(
      /'nonce-[A-Za-z0-9+/=]+' 'sha256-[^']+' 'strict-dynamic'/
    );
    // NextResponse.next({ request: { headers } }) serializa os headers sobrescritos
    // em x-middleware-request-*; é daí que o Next lê o nonce pros scripts inline.
    expect(
      res.headers.get(`x-middleware-request-${CSP_HEADER.toLowerCase()}`)
    ).toBe(csp);
  });

  it("nonce novo a cada request", () => {
    const a = gatedResponse(req("https://palpiteiro.live/jogos", true));
    const b = gatedResponse(req("https://palpiteiro.live/jogos", true));
    expect(a.headers.get(CSP_HEADER)).not.toBe(b.headers.get(CSP_HEADER));
  });
});

describe("landingResponse", () => {
  it('com sessão → 307 pra /jogos (logado nunca vê a landing de "Entrar")', () => {
    const res = landingResponse(req("https://palpiteiro.live/?utm=x", true));
    expect(res.status).toBe(307);
    const loc = new URL(res.headers.get("location") ?? "");
    expect(loc.pathname).toBe("/jogos");
    expect(loc.search).toBe("");
    expect(res.headers.get(CSP_HEADER)).toBeNull();
  });

  it("sem sessão → segue pra landing, sem CSP de nonce (a estática vem do next.config)", () => {
    const res = landingResponse(req("https://palpiteiro.live/", false));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get(CSP_HEADER)).toBeNull();
    expect(
      res.headers.get(`x-middleware-request-${CSP_HEADER.toLowerCase()}`)
    ).toBeNull();
  });
});

describe("isLandingPath", () => {
  it.each(["/", "/index"])("%s é a raiz", (path) => {
    expect(isLandingPath(path)).toBe(true);
  });

  it.each(["/jogos", "/admin", "/indexfoo", "/index/x"])(
    "%s não é a raiz",
    (path) => {
      expect(isLandingPath(path)).toBe(false);
    }
  );
});
