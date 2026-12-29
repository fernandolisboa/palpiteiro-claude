import {
  ApiFootballApiError,
  ApiFootballHttpError,
  ApiFootballUnavailableError,
} from "@/lib/providers/sports-data/api-football/errors";

// Recusa que não passa em segundos (plano que não cobre a temporada, conta suspensa,
// chave inválida, cota do dia): repetir só gasta cota e fila do throttle (8/min) antes
// de a reserva assumir. A 1ª recusa bloqueia as próximas chamadas do mesmo alcance por
// este tempo; depois uma chamada volta a sair, então plano renovado entra sozinho.
// Por processo: cada instância nova gasta uma chamada pra descobrir.
export const UNAVAILABLE_COOLDOWN_MS = 15 * 60_000;

// Chaves do objeto `errors` da API-Football que valem pra conta inteira. `rateLimit`
// (limite por minuto) fica fora de propósito: passa sozinho.
const ACCOUNT_ERROR_KEYS = ["token", "access", "requests"] as const;

const ACCOUNT_SCOPE = "account";

type Block = { until: number; cause: string };
const blocks = new Map<string, Block>();

type Params = Record<string, string | number>;

// O plano recusa por temporada ("try from 2022 to 2024") ou por parâmetro (`last`,
// `next`), não por time ou jogo: o alcance é o endpoint, os nomes dos parâmetros e o
// valor da temporada.
function planScope(endpoint: string, params: Params): string {
  const shape = Object.keys(params)
    .sort()
    .map((k) => (k === "season" ? `season=${params[k]}` : k))
    .join(",");
  return `plan:${endpoint}?${shape}`;
}

function scopeOf(err: unknown): string | null {
  if (err instanceof ApiFootballHttpError) {
    return err.status === 401 || err.status === 403 ? ACCOUNT_SCOPE : null;
  }
  if (err instanceof ApiFootballApiError && !Array.isArray(err.errors)) {
    const errors = err.errors;
    if (ACCOUNT_ERROR_KEYS.some((k) => k in errors)) return ACCOUNT_SCOPE;
    if ("plan" in errors) return planScope(err.endpoint, err.params);
  }
  return null;
}

/** Lança sem ir à rede quando a conta ou este tipo de chamada foi recusado há pouco. */
export function assertApiFootballAvailable(
  endpoint: string,
  params: Params,
  now: number = Date.now(),
): void {
  for (const scope of [ACCOUNT_SCOPE, planScope(endpoint, params)]) {
    const block = blocks.get(scope);
    if (!block) continue;
    if (block.until <= now) {
      blocks.delete(scope);
      continue;
    }
    throw new ApiFootballUnavailableError(
      `API-Football skipped on ${endpoint} until ${new Date(block.until).toISOString()}: ${block.cause}`,
      endpoint,
      params,
    );
  }
}

/** Registra a recusa, se for das que não passam sozinhas. Outros erros são ignorados. */
export function noteApiFootballFailure(
  err: unknown,
  now: number = Date.now(),
): void {
  const scope = scopeOf(err);
  if (scope === null) return;
  const cause =
    err instanceof ApiFootballApiError
      ? JSON.stringify(err.errors)
      : (err as Error).message;
  const until = now + UNAVAILABLE_COOLDOWN_MS;
  blocks.set(scope, { until, cause });
  console.warn(
    JSON.stringify({
      event: "api_football_unavailable",
      scope,
      cause,
      until: new Date(until).toISOString(),
    }),
  );
}

/** Test seam: o bloqueio é por processo e vazaria de um teste pro outro. */
export function __resetApiFootballAvailabilityForTesting(): void {
  blocks.clear();
}
