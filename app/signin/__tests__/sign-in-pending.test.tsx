import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { sendMagicLink, signInWithGoogle } = vi.hoisted(() => ({
  sendMagicLink: vi.fn(),
  signInWithGoogle: vi.fn(),
}));
vi.mock("../actions", () => ({ sendMagicLink, signInWithGoogle }));
vi.mock("next-auth/webauthn", () => ({ signIn: vi.fn() }));

import { SignInMethods } from "../sign-in-methods";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const buttons = () => [...container.querySelectorAll<HTMLButtonElement>("form button")];

it("envio: mostra que o clique foi recebido, trava os botões e o erro não apaga o e-mail (#689)", async () => {
  let finish = (_: string | null) => {};
  sendMagicLink.mockImplementation(
    () => new Promise<string | null>((resolve) => (finish = resolve)),
  );
  await act(async () =>
    root.render(<SignInMethods errorMessage="Este link venceu." callbackPath="/jogos" />),
  );
  const email = container.querySelector<HTMLInputElement>('input[type="email"]')!;
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      email,
      "ana@x.com",
    );
    email.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const submit = buttons().find((b) => b.textContent === "Enviar link de acesso")!;

  submit.focus();
  await act(async () => submit.click());
  expect(submit.textContent).toBe("Enviando link…");
  expect(
    buttons().every((b) => b.disabled || b.getAttribute("aria-disabled") === "true"),
  ).toBe(true);
  // `disabled` no botão focado mandaria o foco pro body.
  expect(submit.disabled).toBe(false);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => submit.click());
  expect(sendMagicLink).toHaveBeenCalledTimes(1);

  await act(async () => finish("Muitos pedidos de link."));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Muitos pedidos de link.",
  );
  expect(submit.textContent).toBe("Enviar link de acesso");
  expect(submit.getAttribute("aria-disabled")).toBeNull();
  expect(document.activeElement).toBe(submit);
  expect(email.value).toBe("ana@x.com");

  // Falha do Google depois: vale o erro do último método tentado.
  signInWithGoogle.mockResolvedValue("Google fora do ar.");
  await act(async () => buttons()[0]!.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Google fora do ar.",
  );
});

it("rede caiu ao pedir o link: a tela fica de pé, com o e-mail e o aviso (#691)", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  sendMagicLink.mockReset().mockRejectedValue(new TypeError("Failed to fetch"));
  await act(async () =>
    root.render(<SignInMethods errorMessage={null} callbackPath="/jogos" />),
  );
  const email = container.querySelector<HTMLInputElement>('input[type="email"]')!;
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      email,
      "ana@x.com",
    );
    email.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    buttons().find((b) => b.textContent === "Enviar link de acesso")!.click(),
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "A conexão caiu antes da resposta. Confira se o link chegou no seu e-mail antes de pedir outro.",
  );
  expect(email.value).toBe("ana@x.com");
  log.mockRestore();
});
