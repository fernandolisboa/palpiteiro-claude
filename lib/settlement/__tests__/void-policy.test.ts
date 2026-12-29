import { describe, expect, it } from "vitest";

import { RESCHEDULE_MAX_SHIFT_MS } from "@/lib/sync/rescheduled-fixtures";
import type { NormalizedFixtureResult } from "@/lib/providers/sports-data/types";
import {
  judgeMatch,
  NO_RESULT_VOID_AFTER_MS,
  type ResultLookup,
} from "@/lib/settlement/void-policy";

const KICKOFF = new Date("2026-05-15T19:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

const answered = (result?: NormalizedFixtureResult): ResultLookup => ({
  answered: true,
  result,
});

function judge(
  lookup: ResultLookup,
  days: number,
  answeredBefore = true,
  checkedBefore = answeredBefore,
) {
  return judgeMatch({
    lookup,
    kickoffAt: KICKOFF,
    now: new Date(KICKOFF.getTime() + days * DAY),
    checkedBefore,
    answeredBefore,
  });
}

const NO_SCORE = { status: "finished", regulationScore: null } as const;

describe("judgeMatch (ADR 0075)", () => {
  it("W.O. anula na hora, mesmo vindo como encerrado e com 3-0", () => {
    expect(
      judge(
        answered({
          status: "finished",
          regulationScore: { home: 3, away: 0 },
          awarded: true,
        }),
        0.2,
        false,
      ),
    ).toEqual({ state: "void", reason: "walkover" });
  });

  it("encerrado com placar liquida; o dado que falta só vence em 7 dias", () => {
    const result = answered({
      status: "finished",
      regulationScore: { home: 2, away: 1 },
    });
    expect(judge(result, 6)).toMatchObject({
      state: "final",
      missingDataExpired: false,
    });
    expect(judge(result, 7)).toMatchObject({
      state: "final",
      missingDataExpired: true,
      rowErrorExpired: false,
    });
    expect(judge(result, 30)).toMatchObject({ rowErrorExpired: true });
  });

  it("consulta anterior que falhou não conta como resposta", () => {
    expect(judge(answered(), 200, false, true)).toEqual({ state: "open" });
    expect(judge(answered(NO_SCORE), 200, false, true)).toEqual({ state: "open" });
    expect(judge({ answered: false }, 120, false, true)).toEqual({
      state: "void",
      reason: "no_result",
    });
  });

  it.each([
    ["cancelado", answered({ status: "cancelled", regulationScore: null }), 3, "cancelled"],
    ["encerrado sem placar de 90'", answered(NO_SCORE), 7, "no_data"],
    ["adiado", answered({ status: "postponed", regulationScore: null }), 60, "no_result"],
    ["não encontrado", answered(), 60, "no_result"],
  ] as const)("%s espera o prazo e então anula", (_name, lookup, days, reason) => {
    expect(judge(lookup, days - 0.1)).toEqual({ state: "open" });
    expect(judge(lookup, days)).toEqual({ state: "void", reason });
  });

  it("provider fora do ar espera 120 dias", () => {
    expect(judge({ answered: false }, 119)).toEqual({ state: "failed" });
    expect(judge({ answered: false }, 120)).toEqual({
      state: "void",
      reason: "no_result",
    });
  });

  it("sem resposta em outro dia, nada é anulado por falta de dado", () => {
    expect(judge(answered(), 200, false)).toEqual({ state: "open" });
    expect(judge(answered(NO_SCORE), 200, false)).toEqual({ state: "open" });
    expect(judge({ answered: false }, 200, false)).toEqual({ state: "failed" });
  });

  it("o prazo do adiado cobre a janela em que o sync reconhece jogo remarcado", () => {
    expect(NO_RESULT_VOID_AFTER_MS).toBeGreaterThanOrEqual(RESCHEDULE_MAX_SHIFT_MS);
  });
});
