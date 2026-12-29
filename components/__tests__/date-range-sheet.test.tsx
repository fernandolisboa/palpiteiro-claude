import { act, use, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));

import { DateRangeSheet } from "@/components/date-range-sheet";

// Abre o "Escolher datas" de verdade (Radix no jsdom) e lê o conteúdo do portal.
describe("DateRangeSheet — conteúdo aberto (#577)", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = "";
  });

  function open(props: Partial<Parameters<typeof DateRangeSheet>[0]> & { surface: "sheet" | "popover" }) {
    act(() => {
      root.render(
        <DateRangeSheet league="all" active={false} label="Escolher datas" {...props} />,
      );
    });
    act(() => {
      container.querySelector("button")!.click();
    });
    return document.querySelector<HTMLElement>('[role="dialog"]')!;
  }

  const buttons = (dialog: HTMLElement) =>
    [...dialog.querySelectorAll("button")].map((b) => b.textContent?.trim());

  it("popover: o dialog tem o nome do título 'Escolher datas'", () => {
    const dialog = open({ surface: "popover" });
    expect(dialog).not.toBeNull();
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy!)?.textContent).toBe("Escolher datas");
  });

  it.each(["popover", "sheet"] as const)("%s sem intervalo aplicado: sem 'Limpar'", (surface) => {
    const dialog = open({ surface });
    expect(buttons(dialog)).toContain("Aplicar");
    expect(buttons(dialog)).not.toContain("Limpar");
  });

  it.each(["popover", "sheet"] as const)("%s com intervalo aplicado: 'Limpar' aparece", (surface) => {
    const dialog = open({
      surface,
      active: true,
      label: "18/10 – 25/10",
      from: "2026-10-18",
      to: "2026-10-25",
    });
    expect(buttons(dialog)).toContain("Limpar");
    expect(dialog.querySelector<HTMLInputElement>('input[aria-label="De"]')?.value).toBe("2026-10-18");
  });

  // Achado 24: o seletor fecha na hora e o chip diz que a lista está vindo.
  it("Limpar fecha o seletor e deixa o chip ocupado até a lista chegar", async () => {
    let arrive = () => {};
    nav.push.mockImplementation(() => {
      // Dentro de uma transição, igual ao router: o estado novo suspende até chegar.
      setGate(new Promise<void>((r) => (arrive = r)));
    });
    let setGate: (p: Promise<void> | null) => void = () => {};
    function Gate() {
      const [p, set] = useState<Promise<void> | null>(null);
      setGate = set;
      if (p) use(p);
      return null;
    }
    act(() => {
      root.render(
        <>
          <DateRangeSheet
            league="all"
            active
            label="18/10 – 25/10"
            from="2026-10-18"
            to="2026-10-25"
            surface="popover"
          />
          <Gate />
        </>,
      );
    });
    act(() => container.querySelector("button")!.click());
    const clear = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent?.trim() === "Limpar",
    )!;
    await act(async () => clear.click());
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector("button")!.getAttribute("aria-busy")).toBe("true");
    await act(async () => arrive());
    expect(container.querySelector("button")!.hasAttribute("aria-busy")).toBe(false);
  });
});
