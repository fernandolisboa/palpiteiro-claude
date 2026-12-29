import { describe, it, expect } from "vitest";

import {
  KICKOFF_FAR_THRESHOLD_MS,
  ODDS_SNAPSHOT_FRESHNESS_FAR_MS,
  ODDS_SNAPSHOT_FRESHNESS_MS,
  oddsFreshnessMsForKickoff,
} from "@/lib/odds/freshness-window";

// oddsFreshnessMsForKickoff é PURA (now injetável). A janela larga (60min) só vale
// pra jogos distantes (>24h); o piso (30min) cobre os iminentes. A validade do cron de
// fechamento é outra (closingCaptureFreshnessMs, closing-line.pglite.test.ts).
describe("oddsFreshnessMsForKickoff", () => {
  const now = new Date("2026-05-15T12:00:00Z");

  it("KO a mais de 24h → janela larga (60min)", () => {
    const kickoff = new Date(now.getTime() + KICKOFF_FAR_THRESHOLD_MS + 60_000);
    expect(oddsFreshnessMsForKickoff(kickoff, now)).toBe(
      ODDS_SNAPSHOT_FRESHNESS_FAR_MS,
    );
  });

  it("KO dentro de 24h → piso (30min)", () => {
    const kickoff = new Date(now.getTime() + 6 * 60 * 60 * 1000); // 6h
    expect(oddsFreshnessMsForKickoff(kickoff, now)).toBe(
      ODDS_SNAPSHOT_FRESHNESS_MS,
    );
  });

  it("KO exatamente em 24h → piso (30min, boundary `>` estrito)", () => {
    const kickoff = new Date(now.getTime() + KICKOFF_FAR_THRESHOLD_MS);
    expect(oddsFreshnessMsForKickoff(kickoff, now)).toBe(
      ODDS_SNAPSHOT_FRESHNESS_MS,
    );
  });

  it("kickoff undefined → piso (30min, back-compat)", () => {
    expect(oddsFreshnessMsForKickoff(undefined, now)).toBe(
      ODDS_SNAPSHOT_FRESHNESS_MS,
    );
  });
});
