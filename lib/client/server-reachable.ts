const PROBE_TIMEOUT_MS = 5_000;

/**
 * O servidor responde agora? Pergunta feita antes de um `router.refresh()` que a pessoa
 * não pediu (ou que não pode custar a tela): sem resposta, o Next troca o refresh por
 * uma navegação do navegador (`fetchServerResponse`), e a página inteira vira a tela de
 * "sem internet", com tudo que estava digitado perdido. `navigator.onLine` sozinho não
 * basta: ele diz "conectado" num Wi-Fi sem saída.
 */
export async function serverReachable(): Promise<boolean> {
  if (navigator.onLine === false) return false;
  try {
    const res = await fetch("/api/version", {
      cache: "no-store",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}
