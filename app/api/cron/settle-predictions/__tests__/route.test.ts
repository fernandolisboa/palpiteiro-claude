// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runSettlement = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settlement/run", () => ({ runSettlement }));

import { GET } from "@/app/api/cron/settle-predictions/route";

const request = (secret?: string) =>
  new Request("http://localhost/api/cron/settle-predictions", {
    headers: secret ? { authorization: `Bearer ${secret}` } : {},
  });

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "segredo-de-teste");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  runSettlement.mockReset();
});

describe("GET /api/cron/settle-predictions", () => {
  it("sem o segredo → 401, sem rodar", async () => {
    expect((await GET(request())).status).toBe(401);
    expect(runSettlement).not.toHaveBeenCalled();
  });

  it.each([
    [true, 200],
    // Um dos tipos nem carregou: aparece como falha no painel da Vercel.
    [false, 500],
  ])("ok: %s → %s", async (ok, status) => {
    runSettlement.mockResolvedValue({ ok });
    expect((await GET(request("segredo-de-teste"))).status).toBe(status);
  });

  it("exceção → 500 sem vazar a mensagem", async () => {
    runSettlement.mockRejectedValue(new Error("postgres://segredo"));
    const res = await GET(request("segredo-de-teste"));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("postgres://");
  });
});
