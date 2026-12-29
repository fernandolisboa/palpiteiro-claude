import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

// Actions "use server" mockadas: o teste prova o comportamento do form com o reset
// automático do React 19 (erro mantém o que foi digitado; sucesso volta pro padrão).
vi.mock("@/app/actions/friend-pools", () => ({
  addFriendPoolEntry: vi.fn(),
  createFriendPool: vi.fn(),
  reopenFriendPoolBets: vi.fn(),
  setFriendPoolScore: vi.fn(),
}));

import {
  addFriendPoolEntry,
  reopenFriendPoolBets,
  setFriendPoolScore,
} from "@/app/actions/friend-pools";
import { AddEntryForm, ManualScoreForm, ReopenBetsForm } from "@/components/friend-pool-forms";

const POOL = "11111111-1111-1111-1111-111111111111";

async function mount() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<AddEntryForm poolId={POOL} homeTeam="Flamengo" awayTeam="Palmeiras" />);
  });
  const form = container.querySelector("form")!;
  const name = container.querySelector<HTMLInputElement>('input[name="bettorName"]')!;
  const kind = container.querySelector<HTMLSelectElement>('select[name="kind"]')!;
  return { container, root, form, name, kind };
}

async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function submit(form: HTMLFormElement) {
  await act(async () => {
    form.requestSubmit();
  });
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.mocked(addFriendPoolEntry).mockReset();
  vi.mocked(setFriendPoolScore).mockReset();
  vi.mocked(reopenFriendPoolBets).mockReset();
});

describe("AddEntryForm", () => {
  it("envia nome, tipo e seleção", async () => {
    vi.mocked(addFriendPoolEntry).mockResolvedValue({ ok: true });
    const { container, form, name, kind, root } = await mount();
    name.value = "Ana";
    await choose(kind, "btts");
    const pick = container.querySelector<HTMLSelectElement>('select[name="pick"]')!;
    await choose(pick, "yes");
    await submit(form);

    const fd = vi.mocked(addFriendPoolEntry).mock.calls[0]![1];
    expect(fd.get("poolId")).toBe(POOL);
    expect(fd.get("bettorName")).toBe("Ana");
    expect(fd.get("kind")).toBe("btts");
    expect(fd.get("pick")).toBe("yes");
    await act(async () => root.unmount());
  });

  it("depois de anotar, o tipo e os campos voltam pro placar exato", async () => {
    vi.mocked(addFriendPoolEntry).mockResolvedValue({ ok: true });
    const { container, form, name, kind, root } = await mount();
    name.value = "Ana";
    await choose(kind, "btts");
    await choose(container.querySelector<HTMLSelectElement>('select[name="pick"]')!, "no");
    await submit(form);

    expect(name.value).toBe("");
    expect(kind.value).toBe("exact_score");
    expect(container.querySelector('input[name="home"]')).not.toBeNull();
    await act(async () => root.unmount());
  });

  it("em erro, mantém o que foi digitado e mostra a mensagem", async () => {
    vi.mocked(addFriendPoolEntry).mockResolvedValue({ ok: false, error: "O jogo já começou." });
    const { container, form, name, kind, root } = await mount();
    name.value = "Bia";
    await choose(kind, "match_result");
    await choose(container.querySelector<HTMLSelectElement>('select[name="pick"]')!, "draw");
    await submit(form);

    expect(container.textContent).toContain("O jogo já começou.");
    expect(name.value).toBe("Bia");
    expect(kind.value).toBe("match_result");
    expect(container.querySelector<HTMLSelectElement>('select[name="pick"]')!.value).toBe("draw");
    await act(async () => root.unmount());
  });
});

describe("ManualScoreForm", () => {
  it("o botão clicado manda o intent (usar placar vs voltar pro do jogo)", async () => {
    vi.mocked(setFriendPoolScore).mockResolvedValue({ ok: true });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ManualScoreForm poolId={POOL} homeTeam="Flamengo" awayTeam="Palmeiras" manual={{ home: 1, away: 0 }} />,
      );
    });
    const buttons = Array.from(container.querySelectorAll("button"));
    const clear = buttons.find((b) => b.textContent?.includes("Voltar pro placar do jogo"))!;
    await act(async () => {
      clear.click();
    });
    const fd = vi.mocked(setFriendPoolScore).mock.calls[0]![1];
    expect(fd.get("intent")).toBe("clear");
    expect(fd.get("poolId")).toBe(POOL);
    await act(async () => root.unmount());
  });
});

describe("placar com os dois times (#574 linha 9, #709)", () => {
  function scoreRow(container: HTMLElement) {
    const home = container.querySelector<HTMLInputElement>('input[name="home"]')!;
    const away = container.querySelector<HTMLInputElement>('input[name="away"]')!;
    const row = home.parentElement!;
    return { home, away, row };
  }

  it("AddEntryForm: campos e nomes no mesmo grid, nome sempre inteiro", async () => {
    const { container, root } = await mount();
    const { home, away, row } = scoreRow(container);
    expect(row.className).toContain("grid");
    expect(away.parentElement).toBe(row);
    expect(home.getAttribute("aria-label")).toBe("Gols do Flamengo");
    expect(home.required).toBe(true);
    const names = Array.from(row.querySelectorAll("span:not([aria-hidden])"));
    expect(names.map((n) => n.textContent)).toEqual(["Flamengo", "Palmeiras"]);
    for (const n of names) expect(n.className).not.toContain("truncate");
    await act(async () => root.unmount());
  });

  it("ManualScoreForm: mesma linha, com o placar manual preenchido", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ManualScoreForm poolId={POOL} homeTeam="Flamengo" awayTeam="Palmeiras" manual={{ home: 2, away: 1 }} />,
      );
    });
    const { home, away, row } = scoreRow(container);
    expect(row.className).toContain("grid");
    expect(away.parentElement).toBe(row);
    expect(home.value).toBe("2");
    expect(away.value).toBe("1");
    expect(home.required).toBe(false);
    await act(async () => root.unmount());
  });
});

describe("ReopenBetsForm (#601)", () => {
  it("envia o bolão e mostra a recusa da action, em vez de um clique morto", async () => {
    vi.mocked(reopenFriendPoolBets).mockResolvedValue({
      ok: false,
      error: "Não deu pra confirmar o placar ao vivo agora. Tente em um minuto.",
    });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<ReopenBetsForm poolId={POOL} note="Reabre as apostas agora." />);
    });
    expect(container.textContent).toContain("Reabre as apostas agora.");
    await submit(container.querySelector("form")!);
    const fd = vi.mocked(reopenFriendPoolBets).mock.calls[0]![1];
    expect(fd.get("poolId")).toBe(POOL);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Não deu pra confirmar o placar ao vivo agora. Tente em um minuto.",
    );
    await act(async () => root.unmount());
  });
});
