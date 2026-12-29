import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Button } from "@/components/ui/button";

// `pending` (ADR 0076): o botão ocupado guarda o foco e não dispara de novo.

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("Button pending", () => {
  it("mantém o foco, avisa aria-disabled e barra clique e envio", async () => {
    const onClick = vi.fn();
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const render = (pending: boolean) =>
      act(async () =>
        root.render(
          <form onSubmit={onSubmit}>
            <Button type="submit" pending={pending} onClick={onClick}>
              Salvar
            </Button>
          </form>,
        ),
      );
    await render(false);
    const button = container.querySelector("button")!;
    button.focus();
    await act(async () => button.click());
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    await render(true);
    expect(document.activeElement).toBe(button);
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await act(async () => button.click());
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    await render(false);
    expect(button.hasAttribute("aria-disabled")).toBe(false);
  });
});
