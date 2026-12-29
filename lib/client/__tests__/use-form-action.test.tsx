import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useFormAction } from "@/lib/client/use-form-action";

type Result = { ok: true } | { ok: false; error: string };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

function Form({
  action,
  resetOnSuccess,
}: {
  action: (prev: Result | null, fd: FormData) => Promise<Result>;
  resetOnSuccess?: boolean;
}) {
  const { state, formProps } = useFormAction(action, { resetOnSuccess });
  return (
    <form {...formProps}>
      <input name="nome" defaultValue="Ana" />
      <button name="intent" value="clear">
        limpar
      </button>
      {state && !state.ok && <p role="alert">{state.error}</p>}
    </form>
  );
}

const field = () => container.querySelector("input")!;

async function submitTyped(
  action: (prev: Result | null, fd: FormData) => Promise<Result>,
  resetOnSuccess?: boolean,
) {
  await act(async () => root.render(<Form action={action} resetOnSuccess={resetOnSuccess} />));
  field().value = "Bia";
  await act(async () => container.querySelector("button")!.click());
}

describe("useFormAction (#691)", () => {
  it("recusa mostra o erro e mantém o que foi digitado", async () => {
    await submitTyped(async () => ({ ok: false, error: "Nome curto." }));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Nome curto.");
    expect(field().value).toBe("Bia");
  });

  it("sem resposta do servidor, a tela fica de pé com o que foi digitado", async () => {
    await submitTyped(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("A conexão caiu");
    expect(field().value).toBe("Bia");
  });

  it("sucesso limpa só com resetOnSuccess, e o botão clicado vai no envio", async () => {
    const action = vi.fn(async (_prev: Result | null, _fd: FormData): Promise<Result> => ({ ok: true }));
    await submitTyped(action);
    expect(action.mock.calls[0][1].get("intent")).toBe("clear");
    expect(action.mock.calls[0][1].get("nome")).toBe("Bia");
    expect(field().value).toBe("Bia");

    await submitTyped(action, true);
    expect(field().value).toBe("Ana");
  });
});
