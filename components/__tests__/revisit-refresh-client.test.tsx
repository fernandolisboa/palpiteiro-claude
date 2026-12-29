import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const serverReachable = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock("@/lib/client/server-reachable", () => ({ serverReachable }));

import { RevisitRefreshClient } from "@/components/revisit-refresh-client";
import { markRouterCacheStale, notePrefetch, resetRouterCacheState } from "@/lib/nav/router-cache";

// Simula a navegação do App Router: a página sai da tela e volta do cache com o MESMO
// render do servidor (mesmo id) — é isso que o cache do roteador faz (#639).
describe("RevisitRefreshClient (#639)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const refresh = vi.fn();
  const router = { refresh } as unknown as AppRouterInstance;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    resetRouterCacheState();
    refresh.mockClear();
    serverReachable.mockReset().mockResolvedValue(true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  async function show(renderId: string, maxAgeMs = 30_000) {
    await act(async () => {
      root.render(
        <AppRouterContext.Provider value={router}>
          <RevisitRefreshClient renderId={renderId} maxAgeMs={maxAgeMs} />
        </AppRouterContext.Provider>,
      );
    });
  }
  function leave() {
    act(() => root.render(<div />));
  }

  it("1ª visita (veio do servidor agora) não relê", async () => {
    await show("r1");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("volta do cache em menos de 30s: mostra o guardado, sem reler", async () => {
    await show("r1");
    leave();
    vi.setSystemTime(1_000_000 + 20_000);
    await show("r1");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("volta do cache depois de 30s: mostra o guardado e relê em segundo plano", async () => {
    await show("r1");
    leave();
    vi.setSystemTime(1_000_000 + 45_000);
    await show("r1");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("de volta à aba depois de 30s relê; antes, não", async () => {
    await show("r1");
    vi.setSystemTime(1_000_000 + 10_000);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(refresh).not.toHaveBeenCalled();
    vi.setSystemTime(1_000_000 + 40_000);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("depois de sair da página, a volta à aba não mexe nela", async () => {
    await show("r1");
    leave();
    vi.setSystemTime(1_000_000 + 40_000);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(refresh).not.toHaveBeenCalled();
  });

  it("depois do refresh chega um id novo: não relê de novo (sem laço)", async () => {
    await show("r1");
    leave();
    vi.setSystemTime(1_000_000 + 45_000);
    await show("r1");
    expect(refresh).toHaveBeenCalledTimes(1);
    await show("r2");
    vi.setSystemTime(1_000_000 + 46_000);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("gravação fora do servidor: a página guardada relê ao reabrir, mesmo nova", async () => {
    await show("r1");
    leave();
    vi.setSystemTime(1_000_000 + 5_000);
    markRouterCacheStale();
    await show("r1");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("página buscada com o mouse há 4 min: abre e relê em seguida", async () => {
    window.history.replaceState(null, "", "/match/1?back=%2Fjogos");
    notePrefetch("/match/1?back=%2Fjogos");
    vi.setSystemTime(1_000_000 + 240_000);
    await show("novo");
    expect(refresh).toHaveBeenCalledTimes(1);
    window.history.replaceState(null, "", "/");
  });

  it("sem App Router (render solto, testes): não faz nada nem quebra", async () => {
    act(() => root.render(<RevisitRefreshClient renderId="x" maxAgeMs={0} />));
    expect(refresh).not.toHaveBeenCalled();
  });

  // Sem servidor o Next troca o refresh por uma navegação do navegador: a página viraria
  // a tela de "sem internet" e levaria a lista e os formulários junto (#691).
  it("sem resposta do servidor não relê; relê quando a conexão volta", async () => {
    await show("r1");
    vi.setSystemTime(1_000_000 + 40_000);
    serverReachable.mockResolvedValue(false);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(refresh).not.toHaveBeenCalled();
    serverReachable.mockResolvedValue(true);
    await act(async () => window.dispatchEvent(new Event("online")));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("saiu da página enquanto perguntava ao servidor: não relê a outra", async () => {
    await show("r1");
    vi.setSystemTime(1_000_000 + 40_000);
    let answer = (_: boolean) => {};
    serverReachable.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    leave();
    await act(async () => answer(true));
    expect(refresh).not.toHaveBeenCalled();
  });
});
