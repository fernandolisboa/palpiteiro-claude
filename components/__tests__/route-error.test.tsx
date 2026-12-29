import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { serverReachable, router, captureException } = vi.hoisted(() => ({
  serverReachable: vi.fn<() => Promise<boolean>>(),
  router: { refresh: vi.fn() },
  captureException: vi.fn(),
}));
vi.mock("@/lib/client/server-reachable", () => ({ serverReachable }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@sentry/nextjs", () => ({ captureException }));

import { RouteError } from "@/components/route-error";

let container: HTMLDivElement;
let root: Root;
const reset = vi.fn();
// O texto que o Next põe no lugar do erro em produção.
const error = Object.assign(
  new Error("An error occurred in the Server Components render."),
  { digest: "abc123" },
);

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <RouteError
        error={error}
        reset={reset}
        title="Não foi possível abrir"
        back={{ href: "/jogos", label: "Ver jogos" }}
      />,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const retry = () =>
  act(async () =>
    [...container.querySelectorAll("button")]
      .find((b) => b.textContent?.includes("Tentar novamente"))!
      .click(),
  );

describe("RouteError (#691)", () => {
  it("mensagem em português com o código, nunca o texto do Next; reporta uma vez", () => {
    expect(container.textContent).not.toContain("An error occurred");
    expect(container.textContent).toContain("Não conseguimos buscar os dados agora.");
    expect(container.textContent).toContain("abc123");
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("tentar novamente busca a página no servidor, não só redesenha", async () => {
    serverReachable.mockResolvedValue(true);
    await retry();
    expect(router.refresh).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("sem conexão: avisa e não troca a tela pela do navegador", async () => {
    serverReachable.mockResolvedValue(false);
    await retry();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Ainda sem conexão com o servidor.");
  });
});
