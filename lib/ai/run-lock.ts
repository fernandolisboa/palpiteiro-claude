// Trava de run pago, por pessoa e pedido (#701, adendo da ADR 0064). O registro do
// navegador só segura a própria aba: com o jogo aberto em duas abas (ou no celular e no
// computador), o segundo clique pagava a mesma análise de novo. Aqui o servidor deixa um
// run por vez: o segundo volta na hora, sem cobrar.
//
// Vercel KV (Upstash) com SET NX EX e um token por dono; sem KV (dev/test), um mapa em
// memória do processo. KV com erro ou lento = segue sem a trava (o limite do dia ainda
// vale): uma falha do KV não pode impedir a análise.

import { Redis } from "@upstash/redis";

// Mais que o teto da função (maxDuration 300s): uma função morta no meio, sem soltar a
// trava, não prende o jogo pra sempre, e um run vivo nunca perde a trava.
export const RUN_LOCK_TTL_MS = 330_000;
// Cada comando ao KV espera no máximo isso, sem novas tentativas (como o marcador).
const KV_TIMEOUT_MS = 1_000;
const RELEASE_ATTEMPTS = 3;

export const RUN_BUSY_MESSAGE =
  "Esta análise já está rodando, talvez em outra aba ou aparelho. Espere terminar e atualize a página pra ver o resultado.";

// Apaga só se a trava ainda é deste dono: um run que passou do TTL não solta a do próximo.
const RELEASE_SCRIPT =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';

let cached: Redis | null = null;

function getRedis(): Redis | null {
  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  cached ??= new Redis({
    url,
    token,
    retry: false,
    signal: () => AbortSignal.timeout(KV_TIMEOUT_MS),
  });
  return cached;
}

const memory = new Map<string, { token: string; expiresAt: number }>();

// false = outro run está com a trava.
async function acquire(key: string, token: string): Promise<boolean> {
  const redis = getRedis();
  if (!redis) {
    const held = memory.get(key);
    if (held && held.expiresAt > Date.now()) return false;
    memory.set(key, { token, expiresAt: Date.now() + RUN_LOCK_TTL_MS });
    return true;
  }
  try {
    const set = await redis.set(key, token, {
      nx: true,
      ex: Math.ceil(RUN_LOCK_TTL_MS / 1000),
    });
    return set !== null;
  } catch (err) {
    logError("acquire_failed", err);
    return true;
  }
}

async function release(key: string, token: string): Promise<void> {
  const redis = getRedis();
  if (!redis) {
    if (memory.get(key)?.token === token) memory.delete(key);
    return;
  }
  // Soltar tenta de novo: uma falha aqui deixaria a pessoa sem analisar até o TTL. O
  // token torna a repetição segura (nunca solta a trava de outro run).
  for (let attempt = 1; ; attempt++) {
    try {
      await redis.eval(RELEASE_SCRIPT, [key], [token]);
      return;
    } catch (err) {
      if (attempt >= RELEASE_ATTEMPTS) {
        logError("release_failed", err);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
    }
  }
}

/**
 * Roda `run` com a trava de `scope` desta pessoa; com outro run do mesmo pedido em voo,
 * devolve `busy()` sem rodar nada. Sem `userId` (sessão ausente) não trava: a action
 * recusa o pedido sozinha.
 */
export async function withRunLock<T>(
  opts: { userId: string | null | undefined; scope: string },
  run: () => Promise<T>,
  busy: () => T,
): Promise<T> {
  if (!opts.userId) return run();
  const key = `palpite:lock:${opts.userId}:${opts.scope}`;
  const token = crypto.randomUUID();
  if (!(await acquire(key, token))) return busy();
  try {
    return await run();
  } finally {
    await release(key, token);
  }
}

function logError(error: string, err: unknown) {
  console.error(
    JSON.stringify({
      scope: "runLock",
      error,
      message: err instanceof Error ? err.message : String(err),
    }),
  );
}
