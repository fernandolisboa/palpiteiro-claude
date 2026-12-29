import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Regressão da auditoria de segurança 2026-11-01 e do #689: o POST cru do Auth.js em
// /api/auth/signin/resend pulava os tetos de envio do magic link. Agora é fechado.
vi.mock("@/auth", () => ({
  handlers: {
    GET: vi.fn(),
    POST: vi.fn(async () => new Response("auth.js", { status: 200 })),
  },
}));

import { POST } from "@/app/api/auth/[...nextauth]/route";
import { handlers } from "@/auth";

const authPost = vi.mocked(handlers.POST);

function post(path: string) {
  return new NextRequest(`https://palpiteiro.live${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ email: "a@ex.com", csrfToken: "t" }).toString(),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/auth/[...nextauth]", () => {
  it.each([
    "/api/auth/signin/resend",
    "/api/auth/signin/resend/",
    "/api/auth/signin//resend",
    "/api/auth/signin/resend?x=1",
  ])("%s → 404, sem chamar o Auth.js", async (path) => {
    const res = await POST(post(path));
    expect(res.status).toBe(404);
    expect(authPost).not.toHaveBeenCalled();
  });

  it.each([
    "/api/auth/signout",
    "/api/auth/callback/passkey",
    "/api/auth/signin/google",
  ])("%s segue pro Auth.js", async (path) => {
    const res = await POST(post(path));
    expect(res.status).toBe(200);
    expect(authPost).toHaveBeenCalledOnce();
  });
});
