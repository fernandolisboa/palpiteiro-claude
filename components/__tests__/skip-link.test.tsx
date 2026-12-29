import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { SkipLink } from "@/components/skip-link";
import { MAIN_ID } from "@/lib/nav/main-id";

it("'Pular para o conteúdo' foca o <main>, que só é focável enquanto tem o foco", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.scrollIntoView ??= vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <>
        <SkipLink />
        <main id={MAIN_ID}>texto</main>
      </>,
    ),
  );
  const main = document.getElementById(MAIN_ID)!;
  await act(async () => container.querySelector("a")!.click());
  expect(document.activeElement).toBe(main);
  main.blur();
  expect(main.hasAttribute("tabindex")).toBe(false);
  await act(async () => root.unmount());
  container.remove();
});
