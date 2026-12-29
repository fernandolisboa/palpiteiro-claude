import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/magic-link-rate-limit", () => ({
  checkMagicLinkRateLimit: vi.fn(),
  checkMagicLinkIpRateLimit: vi.fn(),
  checkMagicLinkGlobalRateLimit: vi.fn(),
}));

import {
  inboxKey,
  isMagicLinkSendAllowed,
  normalizeMagicLinkEmail,
} from "@/lib/auth/magic-link-guard";
import {
  checkMagicLinkGlobalRateLimit,
  checkMagicLinkIpRateLimit,
  checkMagicLinkRateLimit,
} from "@/lib/auth/magic-link-rate-limit";

const emailLimit = vi.mocked(checkMagicLinkRateLimit);
const ipLimit = vi.mocked(checkMagicLinkIpRateLimit);
const globalLimit = vi.mocked(checkMagicLinkGlobalRateLimit);
const headers = new Headers({ "x-forwarded-for": "203.0.113.7" });

beforeEach(() => {
  vi.resetAllMocks();
  emailLimit.mockResolvedValue(true);
  ipLimit.mockResolvedValue(true);
  globalLimit.mockResolvedValue(true);
});

describe("normalizeMagicLinkEmail", () => {
  it("trim + minúsculas", () => {
    expect(normalizeMagicLinkEmail("  Fulano.Silva+x@Ex.com ")).toBe(
      "fulano.silva+x@ex.com",
    );
  });

  // `a@x.com,1` e `a@x.com,2` iam pra mesma caixa (o Auth.js corta na vírgula) contando
  // em chaves de teto diferentes (#689).
  it.each([
    "a@x.com,1",
    "1,a@x.com",
    "a@x.com.",
    "a@x",
    "a@b@x.com",
    '"a"@x.com',
    "a＠x.com",
    "a b@x.com",
    "a@x.com\nb@x.com",
    `${"a".repeat(250)}@x.com`,
    "",
    null,
  ])("recusa %j", (raw) => {
    expect(normalizeMagicLinkEmail(raw)).toBe("");
  });
});

describe("inboxKey — uma chave por caixa de entrada", () => {
  it.each([
    ["vitima+1@x.com", "vitima@x.com"],
    ["vitima+a+b@x.com", "vitima@x.com"],
    ["v.itima@x.com", "v.itima@x.com"],
    ["+tag@x.com", "+tag@x.com"],
    ["v.i.tima+9@gmail.com", "vitima@gmail.com"],
    ["vitima@googlemail.com", "vitima@gmail.com"],
  ])("%s → %s", (email, key) => {
    expect(inboxKey(email)).toBe(key);
  });
});

describe("isMagicLinkSendAllowed", () => {
  it("conta IP, caixa de entrada e global", async () => {
    await expect(
      isMagicLinkSendAllowed("vitima+7@x.com", headers),
    ).resolves.toBe(true);
    expect(ipLimit).toHaveBeenCalledWith("203.0.113.7");
    expect(emailLimit).toHaveBeenCalledWith("vitima@x.com");
    expect(globalLimit).toHaveBeenCalledOnce();
  });

  it.each([
    ["IP", ipLimit],
    ["e-mail", emailLimit],
  ])("teto por %s estourado → recusa sem gastar o global", async (_, limit) => {
    limit.mockResolvedValue(false);
    await expect(isMagicLinkSendAllowed("a@x.com", headers)).resolves.toBe(false);
    expect(globalLimit).not.toHaveBeenCalled();
  });

  it("teto global estourado → recusa", async () => {
    globalLimit.mockResolvedValue(false);
    await expect(isMagicLinkSendAllowed("a@x.com", headers)).resolves.toBe(false);
  });
});
