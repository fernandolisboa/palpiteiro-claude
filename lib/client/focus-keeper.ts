// Guardião de foco (ADR 0076): quando o elemento focado sai da tela (o botão que virou
// progresso, a linha removida, o form remontado com o valor novo), o navegador joga o
// foco no <body>, e quem usa teclado ou leitor de tela perde o lugar. Aqui o foco vai
// pro que ficou mais perto, sem rolar a página. Uma instalação só, no layout raiz.
//
// Destino, nesta ordem:
//  1. o mesmo controle remontado na mesma posição (a flag que virou "Ligar", o "remover"
//     da linha seguinte);
//  2. a marca da região: dentro do `data-focus-scope` mais próximo, o primeiro
//     `data-focus-fallback` visível (ou o primeiro controle, sem marca);
//  3. o controle vizinho, e por fim o próprio contêiner que sobrou.
// Trocou de página: o <main>.
//
// Só age com o foco perdido DE FATO: se a pessoa clicou fora, ou se alguém já focou outra
// coisa, não mexe.

type Trail = { node: Element; index: number }[];
type FocusRecord = {
  el: HTMLElement;
  // Do pai pra cima: o nó e a posição, dentro dele, do filho por onde se desce.
  trail: Trail;
  path: string;
  ring: boolean;
};

const HISTORY = 4;
const CONTROL =
  'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]';
// Focar um campo abre o teclado do celular: só o próprio campo remontado pode.
const TEXT_ENTRY = "input,select,textarea";
const DIALOG = '[role="dialog"],[role="alertdialog"]';

function visible(el: Element): boolean {
  return typeof el.checkVisibility !== "function" || el.checkVisibility({ visibilityProperty: true });
}

function usable(el: Element | null | undefined): el is HTMLElement {
  return (
    el instanceof HTMLElement &&
    el.isConnected &&
    el.matches(CONTROL) &&
    !el.closest("[inert]") &&
    visible(el)
  );
}

function tabbable(el: Element): el is HTMLElement {
  return usable(el) && el.tabIndex >= 0 && !el.matches(TEXT_ENTRY);
}

function record(el: HTMLElement): FocusRecord {
  const trail: Trail = [];
  let child: Element = el;
  for (let node = el.parentElement; node; node = node.parentElement) {
    trail.push({ node, index: Array.prototype.indexOf.call(node.children, child) });
    child = node;
  }
  let ring = false;
  try {
    ring = el.matches(":focus-visible");
  } catch {
    // Navegador (ou jsdom) sem o seletor: sem anel forçado.
  }
  return { el, trail, path: window.location.pathname, ring };
}

// O primeiro ancestral que continua na página (fora do <body>: portal inteiro sumiu).
function survivor(rec: FocusRecord): number {
  const i = rec.trail.findIndex(({ node }) => node.isConnected);
  return i === -1 || rec.trail[i].node.matches("body,html") ? -1 : i;
}

function twin(rec: FocusRecord, from: number): HTMLElement | null {
  let node: Element | undefined = rec.trail[from].node;
  for (let i = from; i >= 0 && node; i--) node = node.children[rec.trail[i].index];
  if (!node || !usable(node) || node.tagName !== rec.el.tagName) return null;
  const same = (attr: string) => node.getAttribute(attr) === rec.el.getAttribute(attr);
  return same("type") && same("data-slot") ? node : null;
}

function marked(root: Element): HTMLElement | null {
  const scope = root.closest("[data-focus-scope]");
  if (!scope) return null;
  return (
    [...scope.querySelectorAll("[data-focus-fallback]")].find(usable) ??
    [...scope.querySelectorAll(CONTROL)].find(tabbable) ??
    null
  );
}

function neighbor(root: Element, index: number): HTMLElement | null {
  const next = root.children[index];
  const controls = (el: Element | null) =>
    el ? [el, ...el.querySelectorAll(CONTROL)].filter(tabbable) : [];
  return controls(next)[0] ?? controls(root.children[index - 1] ?? null).at(-1) ?? null;
}

// Contêiner sem foco próprio: focável só até perder o foco, e sem anel (globals.css).
function asLanding(el: Element | null): HTMLElement | null {
  if (!(el instanceof HTMLElement) || !visible(el)) return null;
  if (!el.hasAttribute("tabindex")) {
    el.tabIndex = -1;
    el.addEventListener("blur", () => el.removeAttribute("tabindex"), { once: true });
  }
  el.setAttribute("data-focus-landing", "");
  el.addEventListener("blur", () => el.removeAttribute("data-focus-landing"), { once: true });
  return el;
}

/** Foca um bloco sem foco próprio (o "Pular para o conteúdo"). */
export function focusLanding(el: HTMLElement): void {
  asLanding(el)?.focus({ preventScroll: true });
}

function destination(doc: Document, history: FocusRecord[]): HTMLElement | null {
  for (const rec of [...history].reverse()) {
    if (rec.path !== window.location.pathname) break;
    if (usable(rec.el)) return rec.el;
    const at = survivor(rec);
    // O foco estava num portal (diálogo, menu) que sumiu inteiro: vale o foco de antes.
    if (at === -1) continue;
    const { node, index } = rec.trail[at];
    return (
      twin(rec, at) ??
      marked(node) ??
      (node.matches("main") ? null : neighbor(node, index)) ??
      asLanding(node)
    );
  }
  return asLanding(doc.querySelector("main"));
}

/** Liga o guardião no documento e devolve o desligar. */
export function installFocusKeeper(doc: Document): () => void {
  let history: FocusRecord[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const last = () => history.at(-1);

  const recover = () => {
    timer = null;
    const lost = last();
    if (!lost || lost.el.isConnected) return;
    const active = doc.activeElement;
    // O Radix devolve o foco à folha inteira quando o controle de dentro some: também conta
    // como perdido (o leitor de tela relê a folha do começo).
    const parked =
      !!active?.matches(DIALOG) && lost.trail.some(({ node }) => node === active);
    if (active && active !== doc.body && !parked) return;
    const to = destination(doc, history);
    // `focusVisible` mantém o anel de quem vinha do teclado e não o mostra pra quem clicou.
    to?.focus({ preventScroll: true, focusVisible: lost.ring } as FocusOptions);
  };

  // Depois dos efeitos e do próprio Radix, que também devolvem o foco: quem focou ganha.
  const schedule = () => {
    if (timer === null) timer = setTimeout(recover, 0);
  };

  const onFocusIn = (e: FocusEvent) => {
    const el = e.target;
    if (!(el instanceof HTMLElement) || el === doc.body) return;
    const prev = last();
    if (prev && !prev.el.isConnected && el.matches(DIALOG) && prev.trail.some((t) => t.node === el)) {
      schedule();
      return;
    }
    if (prev?.el === el) history.pop();
    history.push(record(el));
    if (history.length > HISTORY) history.shift();
  };

  const onFocusOut = (e: FocusEvent) => {
    if (e.relatedTarget) return;
    const el = e.target;
    setTimeout(() => {
      // Ainda na página, ligado e sem o foco: foi a pessoa que saiu (clicou no vazio).
      if (last()?.el !== el || !usable(el as Element)) return;
      if (doc.activeElement === doc.body && doc.hasFocus()) history = [];
    }, 0);
  };

  const observer = new MutationObserver(() => {
    const rec = last();
    if (rec && !rec.el.isConnected) schedule();
  });

  doc.addEventListener("focusin", onFocusIn);
  doc.addEventListener("focusout", onFocusOut);
  observer.observe(doc.body, { childList: true, subtree: true });
  return () => {
    doc.removeEventListener("focusin", onFocusIn);
    doc.removeEventListener("focusout", onFocusOut);
    observer.disconnect();
    if (timer !== null) clearTimeout(timer);
  };
}
