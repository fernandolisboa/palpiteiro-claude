import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { installFocusKeeper } from "@/lib/client/focus-keeper";

// O guardião de foco (ADR 0076): o elemento focado sai da tela, o foco vai pro mais perto.

const settle = () => new Promise((r) => setTimeout(r, 20));
const $ = (sel: string) => document.querySelector<HTMLElement>(sel)!;

let uninstall: () => void;

beforeEach(() => {
  uninstall = installFocusKeeper(document);
});

afterEach(() => {
  uninstall();
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
});

function page(html: string) {
  document.body.innerHTML = `<main id="conteudo">${html}</main>`;
}

describe("installFocusKeeper", () => {
  it("controle remontado na mesma posição recebe o foco de volta", async () => {
    page('<form><input type="text"><button type="submit" id="a">Ligar</button></form>');
    $("#a").focus();
    $("form").innerHTML = '<input type="text"><button type="submit" id="b">Desligar</button>';
    await settle();
    expect(document.activeElement).toBe($("#b"));
  });

  it("vai pra marca da região, não pro primeiro controle", async () => {
    page(
      '<section data-focus-scope><div id="box"><button id="go">Analisar</button></div></section>',
    );
    $("#go").focus();
    $("#box").innerHTML =
      '<a href="#x">outro</a><h2 tabindex="-1" data-focus-fallback id="t">Analisando</h2>';
    await settle();
    expect(document.activeElement).toBe($("#t"));
  });

  it("item removido do fim da lista: o controle vizinho", async () => {
    page('<ul><li><button id="r1">x</button></li><li><button id="r2">x</button></li></ul>');
    $("#r2").focus();
    $("li:last-child").remove();
    await settle();
    expect(document.activeElement).toBe($("#r1"));
  });

  it("não foca campo de texto vizinho (abriria o teclado do celular)", async () => {
    page('<div id="w"><input id="i" type="text"><button id="b">x</button></div>');
    $("#b").focus();
    $("#b").remove();
    await settle();
    expect(document.activeElement).toBe($("#w"));
    // Focável só enquanto tem o foco.
    $("#w").blur();
    expect($("#w").hasAttribute("tabindex")).toBe(false);
  });

  it("diálogo fechado por inteiro: volta pro foco de antes dele", async () => {
    page('<button id="open">Abrir</button>');
    $("#open").focus();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.innerHTML = '<button id="in">Ok</button>';
    document.body.append(dialog);
    $("#in").focus();
    dialog.remove();
    await settle();
    expect(document.activeElement).toBe($("#open"));
  });

  it("diálogo aberto que devolveu o foco a si mesmo: segue pro título do resultado", async () => {
    page("");
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div role="dialog" tabindex="-1"><div data-focus-scope id="s"><button id="reg">Registrar</button></div></div>',
    );
    $("#reg").focus();
    $("#s").innerHTML = '<h3 id="t" tabindex="-1" data-focus-fallback>Registrada</h3>';
    // O Radix faz isto quando o controle de dentro some.
    $('[role="dialog"]').focus();
    await settle();
    expect(document.activeElement).toBe($("#t"));
  });

  it("trocou de página: o <main>", async () => {
    page('<button id="b">x</button>');
    $("#b").focus();
    window.history.pushState(null, "", "/outra");
    page('<button id="c">y</button>');
    await settle();
    expect(document.activeElement).toBe($("main"));
  });

  it("não mexe quando outra coisa já pegou o foco", async () => {
    page('<div data-focus-scope><button id="a">a</button><button id="b">b</button></div><button id="z">z</button>');
    $("#a").focus();
    $("#a").remove();
    $("#z").focus();
    await settle();
    expect(document.activeElement).toBe($("#z"));
  });

  it("não mexe quando a pessoa já tinha saído do controle", async () => {
    page('<div data-focus-scope><button id="a">a</button><button id="b">b</button></div>');
    $("#a").focus();
    $("#a").blur();
    // jsdom: `hasFocus()` precisa ser verdadeiro pra contar como saída da pessoa.
    const hasFocus = document.hasFocus;
    document.hasFocus = () => true;
    await settle();
    document.hasFocus = hasFocus;
    $("#a").remove();
    await settle();
    expect(document.activeElement).toBe(document.body);
  });
});
