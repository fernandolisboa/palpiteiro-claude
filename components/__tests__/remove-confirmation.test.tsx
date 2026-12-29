import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { removeFriendPoolEntry, removePasskey, refresh } = vi.hoisted(() => ({
  removeFriendPoolEntry: vi.fn(),
  removePasskey: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/app/actions/friend-pools", () => ({ removeFriendPoolEntry }));
vi.mock("@/app/actions/profile", () => ({ removePasskey }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("next-auth/webauthn", () => ({ signIn: vi.fn() }));

import { PasskeysSection } from "@/app/(app)/perfil/passkeys-section";
import { RemovePoolEntry } from "@/components/remove-pool-entry";

// #709: nada se apaga com um toque só.
describe("exclusão pede confirmação", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
  });

  const render = (node: ReactNode) => act(async () => root.render(node));
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const click = (label: string, within: ParentNode = document) =>
    act(async () =>
      [...within.querySelectorAll("button")]
        .find((b) => (b.getAttribute("aria-label") ?? b.textContent) === label)!
        .click(),
    );

  const entry = (
    <RemovePoolEntry poolId="p1" entryId="e1" bettorName="Ana" bet="Placar: FLA 2 × 1 PAL" />
  );

  it("bolão: o × só abre a pergunta; cancelar não tira nada", async () => {
    await render(entry);
    await click("Tirar a aposta de Ana");
    expect(removeFriendPoolEntry).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain("Tirar a aposta de Ana?");
    expect(dialog()?.textContent).toContain("Placar: FLA 2 × 1 PAL");
    await click("Cancelar", dialog()!);
    expect(dialog()).toBeNull();
    expect(removeFriendPoolEntry).not.toHaveBeenCalled();
  });

  it("bolão: recusa aparece no diálogo e some ao abrir de novo", async () => {
    removeFriendPoolEntry.mockResolvedValue({ ok: false, error: "O jogo já começou." });
    await render(entry);
    await click("Tirar a aposta de Ana");
    await click("Tirar aposta", dialog()!);
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe("O jogo já começou.");
    await click("Cancelar", dialog()!);
    await click("Tirar a aposta de Ana");
    expect(dialog()?.querySelector('[role="alert"]')).toBeNull();
  });

  it("bolão: confirmar tira a aposta certa e fecha", async () => {
    removeFriendPoolEntry.mockResolvedValue({ ok: true });
    await render(entry);
    await click("Tirar a aposta de Ana");
    await click("Tirar aposta", dialog()!);
    const fd = removeFriendPoolEntry.mock.calls[0]![1] as FormData;
    expect([fd.get("poolId"), fd.get("entryId")]).toEqual(["p1", "e1"]);
    expect(dialog()).toBeNull();
  });

  const passkeys = (
    <PasskeysSection
      authenticators={[
        { credentialID: "cred-a", credentialDeviceType: "multiDevice", credentialBackedUp: true },
        { credentialID: "cred-b", credentialDeviceType: "singleDevice", credentialBackedUp: false },
      ] as Parameters<typeof PasskeysSection>[0]["authenticators"]}
    />
  );

  it("passkey: pede confirmação e remove só a escolhida", async () => {
    removePasskey.mockResolvedValue({ ok: true });
    await render(passkeys);
    await act(async () =>
      [...container.querySelectorAll("button")]
        .filter((b) => b.textContent === "Remover")[1]!
        .click(),
    );
    expect(removePasskey).not.toHaveBeenCalled();
    await click("Remover passkey", dialog()!);
    expect((removePasskey.mock.calls[0]![1] as FormData).get("credentialID")).toBe("cred-b");
    expect(dialog()).toBeNull();
    expect(container.textContent).toContain("Passkey removida.");
  });

  it("passkey: com a remoção em andamento, o diálogo não fecha", async () => {
    let answer: (r: { ok: boolean }) => void = () => {};
    removePasskey.mockReturnValue(new Promise((r) => (answer = r)));
    await render(passkeys);
    await click("Remover", container);
    await click("Remover passkey", dialog()!);
    await act(async () =>
      dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(dialog()).not.toBeNull();
    await act(async () => answer({ ok: true }));
    expect(dialog()).toBeNull();
  });

  it("passkey: recusa aparece no diálogo, que continua aberto", async () => {
    removePasskey.mockResolvedValue({ ok: false, error: "Passkey não encontrada." });
    await render(passkeys);
    await click("Remover", container);
    await click("Remover passkey", dialog()!);
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe("Passkey não encontrada.");
  });
});
