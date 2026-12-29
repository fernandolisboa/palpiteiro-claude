import { describe, expect, it } from "vitest";

import { settledResultState, voidNote } from "@/lib/view/result-state";

describe("settledResultState (ADR 0075)", () => {
  it.each([
    ["won", null, "won"],
    ["lost", null, "lost"],
    ["push", null, "push"],
    ["void", null, "void"],
    ["void", "walkover", "void"],
    ["void", "cancelled", "void"],
    ["void", "no_entry_odd", "void"],
    ["void", "no_data", "unchecked"],
    ["void", "no_result", "unchecked"],
  ] as const)("%s com motivo %s → %s", (result, voidReason, state) => {
    expect(settledResultState({ result, voidReason })).toBe(state);
  });
});

describe("voidNote", () => {
  it("sem motivo gravado (anulada à mão) não inventa um", () => {
    expect(voidNote(null)).toBeNull();
    expect(voidNote("walkover")).toContain("W.O.");
  });
});
