import { beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.fn();
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));

import {
  magicLinkEmail,
  sendMagicLinkEmail,
} from "@/lib/notifications/magic-link-email";

const URL_ =
  "https://palpiteiro.live/api/auth/callback/resend?callbackUrl=https%3A%2F%2Fpalpiteiro.live%2Fjogos&token=t&email=a%40x.com";
const input = { to: "a@x.com", url: URL_, from: "contato@x.com", apiKey: "re_x" };

beforeEach(() => send.mockReset());

describe("e-mail do link de acesso (#689)", () => {
  it("sai em português, com o link nas duas versões", () => {
    const mail = magicLinkEmail(URL_);
    expect(mail.subject).toBe("Seu link para entrar no Palpiteiro");
    expect(mail.text).toContain(URL_);
    expect(mail.html).toContain(`href="${URL_.replaceAll("&", "&amp;")}"`);
    expect(mail.html).toContain('lang="pt-BR"');
    expect(`${mail.subject}${mail.text}${mail.html}`).not.toMatch(/sign in/i);
  });

  it("envia pro destinatário", async () => {
    send.mockResolvedValue({ data: { id: "1" }, error: null });
    await sendMagicLinkEmail(input);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: "a@x.com", from: "contato@x.com" }),
    );
  });

  it("erro do Resend lança (o SDK devolve resolvido)", async () => {
    send.mockResolvedValue({ data: null, error: { message: "quota" } });
    await expect(sendMagicLinkEmail(input)).rejects.toThrow("quota");
  });

  it("sem remetente configurado lança antes de enviar", async () => {
    await expect(sendMagicLinkEmail({ ...input, from: undefined })).rejects.toThrow(
      "RESEND_FROM_EMAIL",
    );
    expect(send).not.toHaveBeenCalled();
  });
});
