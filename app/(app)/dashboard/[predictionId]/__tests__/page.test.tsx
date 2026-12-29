import { beforeEach, describe, expect, it, vi } from "vitest";

const getPredictionDetailForUser = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({ auth: async () => ({ user: { id: "u1", role: "user" } }) }));
vi.mock("@/lib/db/queries/dashboard", () => ({ getPredictionDetailForUser }));
vi.mock("@/lib/db/queries/clv-snapshots", () => ({ getClosingSnapshotForDetail: vi.fn() }));
vi.mock("@/lib/server/request-timezone", () => ({ getRequestTimeZone: async () => "UTC" }));

import PredictionDetailPage from "../page";

const open = (predictionId: string, query: { back?: string | string[] } = {}) =>
  PredictionDetailPage({
    params: Promise.resolve({ predictionId }),
    searchParams: Promise.resolve(query),
  });
const NOT_FOUND = { digest: expect.stringContaining("404") };

describe("/dashboard/[predictionId] (#691)", () => {
  beforeEach(() => void getPredictionDetailForUser.mockReset().mockResolvedValue(null));

  it("id fora do formato uuid: não encontrado, sem ir ao banco", async () => {
    await expect(open("abc")).rejects.toMatchObject(NOT_FOUND);
    expect(getPredictionDetailForUser).not.toHaveBeenCalled();
  });

  it("`back` repetido não derruba a página", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    await expect(open(id, { back: ["/dashboard?a=1", "/x"] })).rejects.toMatchObject(NOT_FOUND);
    expect(getPredictionDetailForUser).toHaveBeenCalledWith(id, "u1");
  });
});
