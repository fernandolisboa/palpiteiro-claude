import { redirect } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { guardAction } from "@/lib/client/guard-action";

const online = (value: boolean) =>
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(value);

describe("guardAction (#691)", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
  afterEach(() => void vi.restoreAllMocks());

  it("resposta normal passa direto, a recusa inclusive", async () => {
    expect(await guardAction(async () => ({ ok: true }))).toEqual({ ok: true });
    const refused = { ok: false, error: "Nome vazio." };
    expect(await guardAction(async () => refused)).toBe(refused);
  });

  it("rede caiu no meio: não afirma que nada foi enviado, e diz o que conferir", async () => {
    const r = await guardAction(() => Promise.reject(new TypeError("Failed to fetch")), {
      hint: "Confira em Suas apostas.",
    });
    expect(r).toEqual({
      ok: false,
      error: "A conexão caiu antes da resposta. Confira em Suas apostas.",
    });
  });

  it("já sem rede ao enviar: diz que nada foi enviado", async () => {
    online(false);
    const r = await guardAction(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(r).toMatchObject({ error: expect.stringContaining("Nada foi enviado") });
  });

  it("erro do servidor: mensagem em português, nunca a do Next", async () => {
    const r = await guardAction(() =>
      Promise.reject(new Error("An error occurred in the Server Components render.")),
    );
    expect(r).toEqual({ ok: false, error: "Algo falhou do nosso lado. Tente de novo." });
  });

  it("redirect() da action segue pro Next", async () => {
    await expect(guardAction(async () => redirect("/bolao/1"))).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT"),
    });
  });
});
