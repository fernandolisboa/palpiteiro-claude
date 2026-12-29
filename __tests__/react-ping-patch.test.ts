// @vitest-environment node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { expect, it } from "vitest";

/**
 * O React que o Next embute precisa guardar o aviso que chega durante o render; sem isso
 * uma transição (action, busca, refresh) às vezes nunca aparece na tela (#691). Falhou
 * depois de atualizar o Next? Ver `patches/README.md`.
 */
it.each(["production", "development"])("react-dom do Next (%s) não perde o ping", (mode) => {
  const file = createRequire(import.meta.url).resolve(
    `next/dist/compiled/react-dom/cjs/react-dom-client.${mode}.js`,
  );
  const source = readFileSync(file, "utf8");
  const start = source.indexOf("function pingSuspendedRoot(");
  expect(start).toBeGreaterThan(-1);
  const body = source.slice(start, source.indexOf("ensureRootIsScheduled(root)", start));
  expect(body).toMatch(
    /\? prepareFreshStack\(root, 0\)\s+: \(workInProgressRootPingedLanes \|= pingedLanes\)/,
  );
});
