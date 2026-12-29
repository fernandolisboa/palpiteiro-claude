import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const jar = new Map<string, string>();

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.has(name) ? { name, value: jar.get(name) } : undefined,
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock("../sign-in-methods", () => ({
  SignInMethods: (p: { errorMessage: string | null; callbackPath: string }) => (
    <div data-callback={p.callbackPath}>{p.errorMessage}</div>
  ),
}));

import { auth } from "@/auth";
import { authConfig } from "@/auth.config";

import SignInPage from "../page";

const authMock = vi.mocked(auth) as unknown as ReturnType<typeof vi.fn>;

async function render(params: Record<string, string>) {
  return renderToStaticMarkup(
    await SignInPage({ searchParams: Promise.resolve(params) }),
  );
}

beforeEach(() => {
  jar.clear();
  authMock.mockReset().mockResolvedValue(null);
});

describe("/signin (#689)", () => {
  it("as páginas de erro e de link enviado do Auth.js caem aqui, não no padrão em inglês", () => {
    expect(authConfig.pages).toEqual({
      signIn: "/signin",
      error: "/signin",
      verifyRequest: "/signin",
    });
  });

  it("repassa a página pedida pros métodos de login", async () => {
    expect(await render({ callbackUrl: "/match/m1?a=b" })).toContain(
      'data-callback="/match/m1?a=b"',
    );
  });

  it("já logado → vai pra página pedida, ou /jogos sem ela", async () => {
    authMock.mockResolvedValue({ user: { id: "u1" } });
    await expect(render({ callbackUrl: "/apostas" })).rejects.toThrow("REDIRECT /apostas");
    await expect(render({})).rejects.toThrow("REDIRECT /jogos");
  });

  it("link enviado: aviso em português, e o voltar guarda a página pedida do cookie", async () => {
    jar.set("__Secure-authjs.callback-url", "https://palpiteiro.live/match/m1");
    const html = await render({ provider: "resend", type: "email" });
    expect(html).toContain("Confira seu e-mail");
    expect(html).toContain('href="/signin?callbackUrl=%2Fmatch%2Fm1"');
    expect(html).not.toContain("data-callback");
  });

  it("link vencido: mensagem própria e a página pedida vem do cookie", async () => {
    jar.set("authjs.callback-url", "http://localhost:3000/match/m1");
    const html = await render({ error: "Verification" });
    expect(html).toContain("Este link já foi usado ou venceu.");
    expect(html).toContain('data-callback="/match/m1"');
  });

  it("visita comum ignora o cookie de um login antigo", async () => {
    jar.set("authjs.callback-url", "http://localhost:3000/match/velho");
    expect(await render({})).toContain('data-callback="/jogos"');
  });

  it("código desconhecido → mensagem genérica, sem mostrar o código", async () => {
    const html = await render({ error: "Configuration" });
    expect(html).toContain("Não foi possível entrar agora.");
    expect(html).not.toContain("Configuration");
  });
});
