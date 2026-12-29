import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useActionStillNewest } from "@/lib/client/use-action-still-newest";

function Probe({ action, server }: { action: { v: string } | null; server: { v: string } }) {
  return <p>{useActionStillNewest(action, server) ? action!.v : server.v}</p>;
}

describe("useActionStillNewest", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    root = createRoot(container);
  });
  afterEach(() => act(() => root.unmount()));

  const shown = (action: { v: string } | null, server: string) => {
    act(() => root.render(<Probe action={action} server={{ v: server }} />));
    return container.textContent;
  };

  it("sem resultado da action, vale o servidor", () => {
    expect(shown(null, "s1")).toBe("s1");
    expect(shown(null, "s2")).toBe("s2");
  });

  it("o resultado vale até o servidor mandar dado diferente, e não volta depois", () => {
    const first = { v: "a1" };
    shown(null, "s1");
    expect(shown(first, "s1")).toBe("a1");
    // Mesmo dado, objeto novo (refresh sem mudança): segue o resultado.
    expect(shown(first, "s1")).toBe("a1");
    // Análise nova por outro caminho: o servidor vence.
    expect(shown(first, "s2")).toBe("s2");
    // Rodou de novo: o resultado novo vence.
    expect(shown({ v: "a2" }, "s2")).toBe("a2");
  });

  it("resultado e dado novo na mesma entrega: vale o resultado", () => {
    shown(null, "s1");
    expect(shown({ v: "a1" }, "s2")).toBe("a1");
  });
});
