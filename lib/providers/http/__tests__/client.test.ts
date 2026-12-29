import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createProviderClient,
  HttpClientNetworkError,
  parseRetryAfterSeconds,
} from "@/lib/providers/http/client";

const client = () =>
  createProviderClient({
    name: "test",
    concurrency: 2,
    throttle: { maxRequests: 100, windowMs: 60_000 },
    quotaHeaders: {},
    retry: { random: () => 0.5 }, // sem ruído: 1 s, depois 2 s
  });

const REQ = { endpoint: "/x", url: "https://example.test/x" };

let sentAt: number[];

function stubFetch(respond: () => Response): void {
  sentAt = [];
  const start = Date.now();
  vi.stubGlobal("fetch", async () => {
    sentAt.push(Date.now() - start);
    return respond();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("espera entre tentativas (achado 6)", () => {
  it.each([503, 429])("HTTP %i sem Retry-After espera 1 s e depois 2 s", async (status) => {
    stubFetch(() => new Response("", { status }));
    const p = client().send(REQ);
    p.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(p).rejects.toMatchObject({ statusCode: status });
    expect(sentAt).toEqual([0, 1000, 3000]);
  });

  it("Retry-After presente manda na espera", async () => {
    stubFetch(() => new Response("", { status: 429, headers: { "retry-after": "5" } }));
    const p = client().send(REQ);
    p.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(p).rejects.toBeDefined();
    expect(sentAt).toEqual([0, 5000, 10_000]);
  });
});

describe("Retry-After longo demais", () => {
  it("desiste na hora em vez de segurar a fila, pra reserva assumir", async () => {
    stubFetch(() => new Response("", { status: 429, headers: { "retry-after": "3600" } }));
    const p = client().send(REQ);
    p.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(100);
    await expect(p).rejects.toMatchObject({ statusCode: 429 });
    expect(sentAt).toEqual([0]);
  });
});

describe("parseRetryAfterSeconds", () => {
  const now = Date.parse("2026-12-29T12:00:00Z");
  it.each([
    [null, undefined],
    ["", undefined],
    ["  ", undefined],
    ["abc", undefined],
    ["-3", undefined],
    ["0", 0],
    ["7", 7],
    ["Tue, 29 Dec 2026 12:00:30 GMT", 30],
    ["Tue, 29 Dec 2026 11:00:00 GMT", 0],
  ])("%j → %j", (header, expected) => {
    expect(parseRetryAfterSeconds(header, now)).toBe(expected);
  });
});

describe("erro de rede", () => {
  it("vira HttpClientNetworkError com a causa, depois das tentativas", async () => {
    const cause = new TypeError("fetch failed");
    stubFetch(() => {
      throw cause;
    });
    const p = client().send(REQ);
    p.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10_000);
    const err = await p.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpClientNetworkError);
    expect((err as Error).cause).toBe(cause);
    expect(sentAt).toHaveLength(3);
  });
});
