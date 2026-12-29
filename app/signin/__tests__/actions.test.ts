import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth", () => ({
  AuthError: class AuthError extends Error {
    constructor(readonly type: string) {
      super(type);
    }
  },
}));
const { captureException, captureMessage } = vi.hoisted(() => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));
vi.mock("@sentry/nextjs", () => ({ captureException, captureMessage }));
vi.mock("@/auth", () => ({ signIn: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
// Como o Next: `redirect` interrompe lançando.
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT ${url}`);
  }),
}));
vi.mock("@/lib/auth/magic-link-rate-limit", () => ({
  checkMagicLinkRateLimit: vi.fn(),
  checkMagicLinkIpRateLimit: vi.fn(),
  checkMagicLinkGlobalRateLimit: vi.fn(),
}));

import { AuthError } from "next-auth";

import { signIn } from "@/auth";
import {
  checkMagicLinkGlobalRateLimit,
  checkMagicLinkRateLimit,
} from "@/lib/auth/magic-link-rate-limit";

import { sendMagicLink, signInWithGoogle } from "../actions";

const signInMock = vi.mocked(signIn) as unknown as ReturnType<typeof vi.fn>;
const authError = (type: string) =>
  new (AuthError as unknown as new (type: string) => Error)(type);

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
}

beforeEach(() => {
  signInMock.mockReset();
  captureException.mockReset();
  captureMessage.mockReset();
  vi.mocked(checkMagicLinkRateLimit).mockReset().mockResolvedValue(true);
  vi.mocked(checkMagicLinkGlobalRateLimit).mockReset().mockResolvedValue(true);
});

describe("actions do /signin (#689)", () => {
  it("magic link: o link leva à página pedida e a tela segue pro aviso de enviado", async () => {
    signInMock.mockResolvedValue("https://p.live/api/auth/verify-request?type=email");
    await expect(
      sendMagicLink(null, form({ email: " A@x.com ", callbackUrl: "/match/m1" })),
    ).rejects.toThrow("REDIRECT /signin?type=email&callbackUrl=%2Fmatch%2Fm1");
    expect(signInMock).toHaveBeenCalledWith("resend", {
      email: "a@x.com",
      redirectTo: "/match/m1",
      redirect: false,
    });
  });

  it("e-mail bloqueado: o AccessDenied lançado vira mensagem, não tela de erro", async () => {
    signInMock.mockRejectedValue(authError("AccessDenied"));
    await expect(sendMagicLink(null, form({ email: "b@x.com" }))).resolves.toMatch(
      /^Não foi possível entrar com este e-mail/,
    );
    expect(captureException).not.toHaveBeenCalled();
  });

  it("falha de envio (?error=Configuration) vira mensagem", async () => {
    signInMock.mockResolvedValue("https://p.live/signin?error=Configuration");
    await expect(sendMagicLink(null, form({ email: "a@x.com" }))).resolves.toMatch(
      /^Não foi possível entrar agora/,
    );
  });

  it("resposta sem destino do Auth.js não vira \"link enviado\"", async () => {
    signInMock.mockResolvedValue("https://p.live/api/auth/signin/resend?");
    await expect(sendMagicLink(null, form({ email: "a@x.com" }))).resolves.toMatch(
      /^Não foi possível entrar agora/,
    );
    expect(captureMessage).toHaveBeenCalledOnce();
  });

  it("banco fora (AdapterError) → mensagem, e o erro vai pro Sentry", async () => {
    signInMock.mockRejectedValue(authError("AdapterError"));
    await expect(sendMagicLink(null, form({ email: "a@x.com" }))).resolves.toMatch(
      /^Não foi possível entrar agora/,
    );
    expect(captureException).toHaveBeenCalledOnce();
  });

  it("KV fora → mensagem, sem enviar", async () => {
    vi.mocked(checkMagicLinkRateLimit).mockRejectedValue(new Error("upstash"));
    await expect(sendMagicLink(null, form({ email: "a@x.com" }))).resolves.toMatch(
      /^Não foi possível entrar agora/,
    );
    expect(signInMock).not.toHaveBeenCalled();
    expect(captureException).toHaveBeenCalledOnce();
  });

  it("erro que não é do Auth.js continua subindo", async () => {
    signInMock.mockRejectedValue(new Error("boom"));
    await expect(sendMagicLink(null, form({ email: "a@x.com" }))).rejects.toThrow("boom");
  });

  it.each([
    ["e-mail inválido", "a@x.com,1", true, "Informe um e-mail válido."],
    ["teto estourado", "a@x.com", false, "Muitos pedidos de link."],
  ])("%s → mensagem, sem chamar o Auth.js", async (_, email, underLimit, message) => {
    vi.mocked(checkMagicLinkRateLimit).mockResolvedValue(underLimit);
    await expect(sendMagicLink(null, form({ email }))).resolves.toContain(message);
    expect(signInMock).not.toHaveBeenCalled();
  });

  it("Google: vai pro consent; callbackUrl externo é descartado", async () => {
    signInMock.mockResolvedValue("https://accounts.google.com/o?x=1");
    await expect(
      signInWithGoogle(null, form({ callbackUrl: "https://evil.com" })),
    ).rejects.toThrow("REDIRECT https://accounts.google.com/o?x=1");
    expect(signInMock).toHaveBeenCalledWith("google", {
      redirectTo: "/jogos",
      redirect: false,
    });
  });
});
