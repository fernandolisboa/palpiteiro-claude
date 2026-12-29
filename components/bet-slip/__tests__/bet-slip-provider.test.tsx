import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/actions/bet-slip", () => ({ registerBetSlip: vi.fn() }));
vi.mock("@/app/actions/bet-slip-explain", () => ({ explainBetSlip: vi.fn() }));
vi.mock("@/app/actions/bets", () => ({ parseBet: vi.fn() }));

import { registerBetSlip, type RegisterBetSlipResult } from "@/app/actions/bet-slip";
import { parseBet, type ParseBetResult } from "@/app/actions/bets";
import { BetSlipProvider } from "@/components/bet-slip/bet-slip-provider";
import { MarketTable } from "@/components/bet-slip/market-table";
import { SlipMobileBar } from "@/components/bet-slip/slip-mobile-bar";
import { SlipPanel } from "@/components/bet-slip/slip-panel";
import { MAX_SLIP_SELECTIONS } from "@/lib/bets/slip-markets";
import { scorelineMatrix } from "@/lib/quant/scoreline-model";
import { toBetGridView } from "@/lib/view/bet-slip";

const MATCH_ID = "11111111-1111-1111-1111-111111111111";
const TEAMS = { home: "Flamengo", away: "Palmeiras" };
const grid = toBetGridView({
  teams: TEAMS,
  model: {
    source: "dixon_coles",
    degraded: false,
    lambdaHome: 1.6,
    lambdaAway: 1.0,
    matrix: scorelineMatrix(1.6, 1.0),
  },
  references: new Map(),
  analysis: new Map(),
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.mocked(registerBetSlip).mockReset();
  vi.mocked(parseBet).mockReset();
  vi.restoreAllMocks();
});

// Duas instâncias do painel (a coluna do desktop e a folha do celular) no mesmo provider.
async function mountPage(g = grid) {
  await act(async () =>
    root.render(
      <BetSlipProvider matchId={MATCH_ID}>
        <MarketTable grid={g} />
        <div data-testid="panel-a">
          <SlipPanel />
        </div>
        <div data-testid="panel-b">
          <SlipPanel />
        </div>
        <div data-testid="bar">
          <SlipMobileBar />
        </div>
      </BetSlipProvider>,
    ),
  );
}

const panel = (id: "a" | "b") =>
  container.querySelector(`[data-testid="panel-${id}"]`)!.textContent ?? "";

function cell(label: RegExp): HTMLButtonElement {
  const b = Array.from(container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")).find(
    (el) => label.test(el.textContent ?? ""),
  );
  if (!b) throw new Error(`célula não encontrada: ${label}`);
  return b;
}

const click = (el: HTMLElement) => act(async () => el.click());

const REGISTERED: RegisterBetSlipResult = {
  ok: true,
  registered: 1,
  evaluation: {
    mode: "simples",
    legs: [],
    combo: null,
    stakeRuleNote: "Stake sugerido pelas bandas.",
    modelCaveat: "Leia o edge como opinião do modelo.",
  },
  slipIds: ["slip-1"],
  explainable: false,
};
const bar = () => container.querySelector('[data-testid="bar"]')!.textContent ?? "";
// O aviso que se vê: a região viva ao lado é só pro leitor de tela.
const barNotice = () =>
  container.querySelector('[data-testid="bar"] p:not(.sr-only)')?.textContent ?? null;
const submitSlip = () =>
  act(async () =>
    container.querySelector<HTMLFormElement>('[data-testid="panel-a"] form')!.requestSubmit(),
  );

describe("BetSlipProvider", () => {
  it("uma seleção por mercado: trocar o lado substitui", async () => {
    await mountPage();
    await click(cell(/^Flamengo(?! ou)/));
    await click(cell(/^Palmeiras/));
    expect(panel("a")).toContain("suas apostas (1)");
    expect(panel("a")).toContain("Vitória do Palmeiras");
    expect(panel("a")).not.toContain("Vitória do Flamengo");
    expect(cell(/^Palmeiras/).getAttribute("aria-pressed")).toBe("true");
  });

  it("placar exato aceita vários; tocar de novo tira", async () => {
    await mountPage();
    const scores = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
    ).filter((b) => /^\d × \d/.test(b.textContent ?? ""));
    await click(scores[0]);
    await click(scores[1]);
    expect(panel("a")).toContain("suas apostas (2)");
    await click(scores[0]);
    expect(panel("a")).toContain("suas apostas (1)");
  });

  it(`limite de ${MAX_SLIP_SELECTIONS} seleções, com aviso`, async () => {
    await mountPage();
    const all = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
    );
    // Uma por mercado (6 grupos) + placares: passa do limite.
    const picks = [
      ...grid.groups.map((g) => all.find((b) => b.textContent?.startsWith(g.selections[0].label))!),
      ...all.filter((b) => /^\d × \d/.test(b.textContent ?? "")),
    ];
    for (const b of picks) await click(b);
    expect(panel("a")).toContain(`suas apostas (${MAX_SLIP_SELECTIONS})`);
    expect(panel("a")).toContain(`No máximo ${MAX_SLIP_SELECTIONS} seleções por vez.`);
  });

  it("as duas instâncias do painel mostram o mesmo estado", async () => {
    await mountPage();
    await click(cell(/^Empate/));
    expect(panel("a")).toContain("suas apostas (1)");
    expect(panel("b")).toContain("suas apostas (1)");
    const limpar = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-testid="panel-b"] button'),
    ).find((b) => b.textContent === "limpar")!;
    await click(limpar);
    expect(panel("a")).not.toContain("suas apostas (1)");
    expect(panel("b")).not.toContain("suas apostas (1)");
  });

  it("registrar com sucesso limpa a lista e mostra a avaliação", async () => {
    vi.mocked(registerBetSlip).mockResolvedValue(REGISTERED);
    await mountPage();
    await click(cell(/^Empate/));
    const form = container.querySelector<HTMLFormElement>('[data-testid="panel-a"] form')!;
    await act(async () => form.requestSubmit());
    await act(async () => {});
    expect(registerBetSlip).toHaveBeenCalledTimes(1);
    // Tabela de pré-jogo: o payload diz que não é a tabela ao vivo.
    const fd = vi.mocked(registerBetSlip).mock.calls[0][1];
    expect(JSON.parse(String(fd.get("slip"))).gridLive).toBe(false);
    expect(panel("a")).not.toContain("suas apostas (1)");
    expect(panel("a")).toContain("aposta registrada");
    expect(panel("b")).toContain("aposta registrada");
  });

  it("tabela ao vivo: o payload leva gridLive e a odd não vem pré-preenchida", async () => {
    vi.mocked(registerBetSlip).mockResolvedValue({ ok: false, error: "x" });
    const liveGrid = toBetGridView({
      teams: TEAMS,
      model: null,
      references: new Map(),
      analysis: new Map(),
      live: { score: { home: 0, away: 0 }, minuteLabel: "10'" },
    });
    await mountPage(liveGrid);
    await click(cell(/^Empate/));
    const form = container.querySelector<HTMLFormElement>('[data-testid="panel-a"] form')!;
    await act(async () => form.requestSubmit());
    await act(async () => {});
    const fd = vi.mocked(registerBetSlip).mock.calls[0][1];
    const sent = JSON.parse(String(fd.get("slip")));
    expect(sent.gridLive).toBe(true);
    expect(sent.legs[0].userOdd).toBeUndefined();
  });

  it("seleção tocada enquanto registra não foi junto: continua na lista (#691)", async () => {
    let finish = (_: RegisterBetSlipResult) => {};
    vi.mocked(registerBetSlip).mockImplementation(
      () => new Promise((resolve) => (finish = resolve)),
    );
    await mountPage();
    await click(cell(/^Empate/));
    await submitSlip();
    await click(cell(/^Mais de 2,5/));
    expect(panel("a")).toContain("suas apostas (2)");
    await act(async () => finish(REGISTERED));
    expect(panel("a")).toContain("suas apostas (1)");
    expect(panel("a")).toContain("Mais de 2,5");
    expect(panel("a")).not.toContain("Empate");
  });

  it("rede caiu ao registrar: a lista e a odd digitada ficam, com o aviso (#691)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(registerBetSlip).mockRejectedValue(new TypeError("Failed to fetch"));
    await mountPage();
    await click(cell(/^Empate/));
    await submitSlip();
    expect(panel("a")).toContain("suas apostas (1)");
    expect(panel("a")).toContain("A conexão caiu antes da resposta.");
    // No celular o painel está numa folha fechada: a barra também diz.
    expect(barNotice()).toContain("A conexão caiu antes da resposta.");
  });

  // Toca em mais seleções do que cabe; devolve os placares, pra abrir vaga.
  async function overfill() {
    const all = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
    );
    const scores = all.filter((b) => /^\d × \d/.test(b.textContent ?? ""));
    const picks = [
      ...grid.groups.map((g) => all.find((b) => b.textContent?.startsWith(g.selections[0].label))!),
      ...scores,
    ];
    for (const b of picks) await click(b);
    return scores;
  }
  const notice = `No máximo ${MAX_SLIP_SELECTIONS} seleções por vez.`;

  it("celular: o aviso de lista cheia aparece na barra e sai ao abrir vaga (#691)", async () => {
    await mountPage();
    const scores = await overfill();
    expect(barNotice()).toBe(notice);
    await click(scores[0]);
    expect(barNotice()).toBeNull();
    expect(bar()).not.toContain(notice);
  });

  it("celular: a falha do registro toma o lugar do aviso de lista cheia (#691)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(registerBetSlip).mockRejectedValue(new TypeError("Failed to fetch"));
    await mountPage();
    await overfill();
    expect(barNotice()).toBe(notice);
    await submitSlip();
    expect(barNotice()).toContain("A conexão caiu");
  });

  it("falha que chega com a lista já vazia sai na próxima seleção (#691)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let fail = (_: Error) => {};
    vi.mocked(registerBetSlip).mockImplementation(() => new Promise((_, no) => (fail = no)));
    await mountPage();
    await click(cell(/^Empate/));
    await submitSlip();
    await click(cell(/^Empate/));
    await act(async () => fail(new TypeError("Failed to fetch")));
    expect(barNotice()).toContain("A conexão caiu");
    await click(cell(/^Flamengo(?! ou)/));
    expect(barNotice()).toBeNull();
  });

  it("lista esvaziada: a falha do registro antigo não volta na próxima seleção (#691)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(registerBetSlip).mockRejectedValue(new TypeError("Failed to fetch"));
    await mountPage();
    await click(cell(/^Empate/));
    await submitSlip();
    expect(bar()).toContain("A conexão caiu");
    await click(cell(/^Empate/));
    await click(cell(/^Flamengo(?! ou)/));
    expect(bar()).toContain("Suas apostas (1)");
    expect(bar()).not.toContain("A conexão caiu");
    expect(panel("a")).not.toContain("A conexão caiu");
  });

  const PARSED_BTTS = {
    ok: true,
    rawInput: "Ambas marcam, odd 1,90",
    parseAiCallId: null,
    comboUserOdd: null,
    warnings: [],
    legs: [
      {
        kind: "btts",
        params: { selection: "yes" },
        selectionLabel: "Ambas marcam: sim",
        userOdd: 1.9,
      },
    ],
  } as unknown as ParseBetResult;

  it("registro e leitura do texto chegam juntos: a aposta registrada não volta (#691)", async () => {
    let registered = (_: RegisterBetSlipResult) => {};
    let parsed = (_: ParseBetResult) => {};
    vi.mocked(registerBetSlip).mockImplementation(() => new Promise((r) => (registered = r)));
    vi.mocked(parseBet).mockImplementation(() => new Promise((r) => (parsed = r)));
    await mountPage();
    await click(cell(/^Empate/));
    await submitSlip();
    const text = container.querySelector<HTMLTextAreaElement>("textarea")!;
    text.value = "Ambas marcam, odd 1,90";
    await act(async () => text.form!.requestSubmit());
    await act(async () => registered(REGISTERED));
    await act(async () => parsed(PARSED_BTTS));
    expect(panel("a")).toContain("aposta registrada");
    expect(panel("a")).toContain("suas apostas (1)");
    expect(panel("a")).toContain("Ambas marcam: sim");
    expect(panel("a")).not.toContain("Empate");
  });

  it("lista cheia: a leitura não entra e o texto fica (#691)", async () => {
    vi.mocked(parseBet).mockResolvedValue(PARSED_BTTS);
    await mountPage();
    const scores = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
    ).filter((b) => /^\d × \d/.test(b.textContent ?? ""));
    for (const b of scores) await click(b);
    const others = [/^Flamengo(?! ou)/, /^Mais de 1,5/, /^Mais de 2,5/, /^Mais de 3,5/];
    for (const o of others.slice(0, MAX_SLIP_SELECTIONS - scores.length)) await click(cell(o));
    expect(panel("a")).toContain(`suas apostas (${MAX_SLIP_SELECTIONS})`);
    const text = container.querySelector<HTMLTextAreaElement>("textarea")!;
    text.value = "Ambas marcam, odd 1,90";
    await act(async () => text.form!.requestSubmit());
    expect(bar()).toContain(`No máximo ${MAX_SLIP_SELECTIONS} seleções por vez.`);
    expect(text.value).toBe("Ambas marcam, odd 1,90");
  });

  describe("texto livre (#691)", () => {
    const textarea = () => container.querySelector<HTMLTextAreaElement>("textarea")!;
    async function sendText(result: () => Promise<ParseBetResult>) {
      vi.mocked(parseBet).mockImplementation(result);
      await mountPage();
      textarea().value = "Empate, odd 3,20";
      await act(async () => textarea().form!.requestSubmit());
      expect(parseBet).toHaveBeenCalledTimes(1);
      expect(vi.mocked(parseBet).mock.calls[0][1].get("text")).toBe("Empate, odd 3,20");
    }

    it("recusa mantém o texto", async () => {
      await sendText(async () => ({ ok: false, error: "Não entendi a aposta." }));
      expect(container.textContent).toContain("Não entendi a aposta.");
      expect(textarea().value).toBe("Empate, odd 3,20");
    });

    it("rede caiu mantém o texto", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      await sendText(async () => {
        throw new TypeError("Failed to fetch");
      });
      expect(container.textContent).toContain("A conexão caiu antes da resposta.");
      expect(textarea().value).toBe("Empate, odd 3,20");
    });

    it("virou seleção: o texto sai", async () => {
      await sendText(async () => ({
        ok: true,
        rawInput: "Empate, odd 3,20",
        parseAiCallId: null,
        comboUserOdd: null,
        warnings: [],
        legs: [
          {
            kind: "match_result",
            params: { selection: "draw" },
            selectionLabel: "Empate",
            userOdd: 3.2,
          },
        ],
      }) as unknown as ParseBetResult);
      expect(panel("a")).toContain("suas apostas (1)");
      expect(textarea().value).toBe("");
    });
  });
});
