// Janelas temporais do CLV (#180). Forward-capture: a closing line é capturada AO
// VIVO perto do kickoff (nenhum provider dá odds históricas de fechamento — ADR 0025).
//
// CAPTURA: o cron (a cada 30min) busca odds dos jogos com KO nos próximos 90min que
// têm predição non-pass. A validade da captura vem de `closingCaptureFreshnessMs`, não
// do frescor geral de 30min.
export const CLV_CAPTURE_LOOKAHEAD_MS = 90 * 60 * 1000;

// LEITURA: a "closing line" de uma predição é o ÚLTIMO snapshot em [KO−40min, KO].
// 40min (> 30min da cadência do cron) pega o capture de fechamento E DESCARTA
// snapshots de análise mais velhos — assim o CLV fica `null` (honesto) quando não há
// captura genuína perto do KO, em vez de comparar com uma odd de horas/dias antes e
// fabricar um CLV≈0 enganoso. [[prefer-skip-over-silent-wrong-settle]]
export const CLV_CLOSING_WINDOW_MS = 40 * 60 * 1000;

// Último run do cron antes do apito: cadência de 30min + 1min de folga pro relógio.
export const CLV_LAST_RUN_MS = 31 * 60 * 1000;

// Validade de uma captura ANTES do último run: 60min, pra KO−90/KO−60 gastar uma busca
// só. Ela não serve de fechamento; mantém a odd recente pra reconferência com a
// escalação (#619), que lê do banco.
export const CLV_EARLY_FRESHNESS_MS = 60 * 60 * 1000;

/**
 * Idade máxima pra captura existente dispensar a busca do cron de fechamento (#699).
 *
 * No último run só vale captura feita em [KO−40min, KO], que é a que a leitura aceita.
 * Com o frescor geral de 30min, igual à cadência do cron, os segundos de atraso de cada
 * run decidiam: a captura de KO−60 ainda "fresca" em KO−30 fazia o último run pular, e
 * ~1/3 dos jogos ficava sem fechamento. Apito em :05/:10 tem dois runs na janela de
 * leitura; a busca fica pro último, que dá a odd mais perto do apito.
 */
export function closingCaptureFreshnessMs(kickoffAt: Date, now: Date): number {
  const msToKickoff = kickoffAt.getTime() - now.getTime();
  return msToKickoff <= CLV_LAST_RUN_MS
    ? CLV_CLOSING_WINDOW_MS - msToKickoff
    : CLV_EARLY_FRESHNESS_MS;
}
