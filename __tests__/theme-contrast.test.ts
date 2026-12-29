// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Contraste mínimo do WCAG AA (4,5:1) nos pares de cor que já ficaram abaixo dele (#705):
 * o texto do botão principal e o do aviso. Lê os tokens do globals.css.
 */

const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
const block = (selector: string) => {
  const found = [...css.matchAll(/^(\S+) \{\n([\s\S]*?)^\}/gm)].find(
    ([, name, body]) => name === selector && body.includes("--background:"),
  );
  if (!found) throw new Error(`bloco ausente: ${selector}`);
  return found[2];
};
const THEMES = { claro: block(":root"), escuro: block(".dark") };

// Luminância relativa do WCAG a partir do oklch (conversão do CSS Color 4, com corte no
// sRGB e arredondada pra 8 bits, como o navegador pinta).
function luminance(theme: string, token: string): number {
  const m = theme.match(new RegExp(`--${token}: oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`));
  if (!m) throw new Error(`token ausente: ${token}`);
  const [L, C, H] = m.slice(1).map(Number);
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const n = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const channel = (linear: number) => {
    const c = linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
    const v = Math.round(Math.min(1, Math.max(0, c)) * 255) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel(4.0767416621 * l - 3.3077115913 * n + 0.2309699292 * s) +
    0.7152 * channel(-1.2684380046 * l + 2.6097574011 * n - 0.3413193965 * s) +
    0.0722 * channel(-0.0041960863 * l - 0.7034186147 * n + 1.707614701 * s)
  );
}

function contrast(theme: string, fg: string, bg: string): number {
  const [hi, lo] = [luminance(theme, fg), luminance(theme, bg)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe.each(Object.entries(THEMES))("contraste no tema %s", (_, theme) => {
  it.each([
    ["primary-foreground", "primary"],
    ["warn-fg", "warn-soft"],
    ["warn-fg", "background"],
  ])("%s sobre %s passa de 4,5:1", (fg, bg) => {
    expect(contrast(theme, fg, bg)).toBeGreaterThanOrEqual(4.5);
  });
});
