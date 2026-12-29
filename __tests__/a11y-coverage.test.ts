// @vitest-environment node
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { describe, expect, it } from "vitest";

/** Travas de acessibilidade da ADR 0076 (foco e estrutura da página). */

const ROOT = process.cwd();

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return entry === "__tests__" ? [] : tsxFiles(full);
    return entry.endsWith(".tsx") && !entry.endsWith(".test.tsx") ? [full] : [];
  });
}

// Sem os comentários: eles citam o que não fazer.
const source = (f: string) =>
  readFileSync(f, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const files = [...tsxFiles(join(ROOT, "app")), ...tsxFiles(join(ROOT, "components"))].map(
  (f) => ({ path: relative(ROOT, f).split(sep).join("/"), src: source(f) }),
);

const BUSY =
  /(?<!aria-)\bdisabled=\{[^}]*(pending|busy|loading|saving|submitting|registering|refreshing|parsing)/i;

describe("acessibilidade", () => {
  it("botão ocupado usa `pending`, não `disabled` (que joga o foco fora)", () => {
    expect(files.filter((f) => BUSY.test(f.src)).map((f) => f.path)).toEqual([]);
  });

  it("todo <main> é o alvo do 'Pular para o conteúdo'", () => {
    const mains = files.flatMap((f) =>
      [...f.src.matchAll(/<main\b[^>]*>/g)].map((m) => ({ path: f.path, tag: m[0] })),
    );
    expect(mains.length).toBeGreaterThan(0);
    expect(
      mains.filter((m) => !/id=\{MAIN_ID\}/.test(m.tag)),
    ).toEqual([]);
    // Com tabindex fixo, clicar num texto foca o <main> e o Tab recomeça do topo.
    expect(mains.filter((m) => /tabIndex/.test(m.tag))).toEqual([]);
  });

  it("nas telas do AppShell o <main> é um só, o dele", () => {
    const inShell = files.filter(
      (f) =>
        f.path.startsWith("app/(app)/") ||
        f.path.startsWith("app/como-funciona/") ||
        f.path === "app/not-found-content.tsx" ||
        (f.path.startsWith("components/") && f.path !== "components/app-shell.tsx"),
    );
    expect(inShell.filter((f) => /<main\b/.test(f.src)).map((f) => f.path)).toEqual([]);
  });

  it("cada tela do admin tem o próprio título na aba", () => {
    const pages = files.filter((f) => /^app\/\(app\)\/admin\/.+\/page\.tsx$/.test(f.path));
    const titles = pages.map((f) => f.src.match(/metadata: Metadata = \{ title: "([^"]+)" \}/)?.[1]);
    expect(titles).not.toContain(undefined);
    expect(new Set(titles).size).toBe(pages.length);
  });
});
