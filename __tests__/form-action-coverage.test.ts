// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Trava do #691: `useActionState` com a server action direto derruba a tela quando a
 * rede cai (a rejeição sobe pro error boundary), e `<form action>` apaga os campos
 * depois de uma recusa. Form com server action usa `useFormAction` ou `ActionForm`.
 */
const ROOT = process.cwd();

// Quem chama o hook do React direto, e por quê.
const ALLOWED = new Set([
  "lib/client/use-form-action.ts",
  // Envio nativo antes da hidratação (sem JS); com JS o run vai pelo store e a reserva,
  // pelo guardAction.
  "components/palpites/palpite-hero.tsx",
  // guardAction nos dois métodos; o estado é a mensagem, não `{ ok }`.
  "app/signin/sign-in-methods.tsx",
]);

const SKIP = new Set(["node_modules", "__tests__"]);
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return SKIP.has(e.name) ? [] : sources(full);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [full] : [];
  });
}

const files = ["app", "components", "lib"].flatMap((d) => sources(join(ROOT, d)));
const using = (pattern: RegExp) =>
  files.filter((f) => pattern.test(readFileSync(f, "utf8"))).map((f) => relative(ROOT, f));

describe("forms com server action (#691)", () => {
  it("só o useFormAction chama useActionState", () => {
    expect(using(/\buseActionState\(|\buseActionState</).filter((f) => !ALLOWED.has(f))).toEqual([]);
  });

  it("as exceções existem, chamam o hook e passam pelo guardAction", () => {
    for (const file of ALLOWED) {
      const source = readFileSync(join(ROOT, file), "utf8");
      expect(source, file).toMatch(/\buseActionState[(<]/);
      expect(source, file).toContain("guardAction(");
    }
  });

  it("nenhum outro <form> recebe a action direto", () => {
    // `action="/rota"` é GET comum; `action={...}` é server action.
    const found = files
      .filter((f) => /<form\b[^>]*?\saction=\{/.test(readFileSync(f, "utf8")))
      .map((f) => relative(ROOT, f));
    expect(found.filter((f) => !ALLOWED.has(f))).toEqual([]);
  });
});
