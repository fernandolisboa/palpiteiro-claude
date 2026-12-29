import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redis = vi.hoisted(() => ({ set: vi.fn(), eval: vi.fn() }));
vi.mock("@upstash/redis", () => ({
  Redis: class {
    set = redis.set;
    eval = redis.eval;
  },
}));

import { RUN_LOCK_TTL_MS, withRunLock } from "@/lib/ai/run-lock";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

const lock = (userId: string | null, scope: string, run: () => Promise<string>) =>
  withRunLock({ userId, scope }, run, () => "ocupado");

describe("trava de run pago (#701)", () => {
  beforeEach(() => {
    redis.set.mockReset();
    redis.eval.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("sem KV (memória do processo)", () => {
    beforeEach(() => {
      vi.stubEnv("KV_REST_API_URL", "");
      vi.stubEnv("KV_REST_API_TOKEN", "");
    });

    it("o segundo pedido igual não roda; outra pessoa ou outro jogo roda", async () => {
      const gate = deferred();
      const first = lock("u1", "hero:a", async () => {
        await gate.promise;
        return "rodou";
      });
      const second = vi.fn(async () => "rodou de novo");
      expect(await lock("u1", "hero:a", second)).toBe("ocupado");
      expect(second).not.toHaveBeenCalled();
      expect(await lock("u2", "hero:a", async () => "outro")).toBe("outro");
      expect(await lock("u1", "hero:b", async () => "outro")).toBe("outro");
      gate.resolve();
      expect(await first).toBe("rodou");
      expect(await lock("u1", "hero:a", second)).toBe("rodou de novo");
    });

    it("run que lança solta a trava", async () => {
      await expect(
        lock("u1", "erro", async () => {
          throw new Error("x");
        }),
      ).rejects.toThrow("x");
      expect(await lock("u1", "erro", async () => "ok")).toBe("ok");
    });

    it("trava de função morta vence sozinha, e o dono velho não solta a do novo", async () => {
      vi.useFakeTimers();
      const old = deferred();
      const current = deferred();
      const stuck = lock("u1", "ttl", async () => {
        await old.promise;
        return "velho";
      });
      vi.advanceTimersByTime(RUN_LOCK_TTL_MS + 1);
      const fresh = lock("u1", "ttl", async () => {
        await current.promise;
        return "novo";
      });
      old.resolve();
      expect(await stuck).toBe("velho");
      expect(await lock("u1", "ttl", async () => "terceiro")).toBe("ocupado");
      current.resolve();
      expect(await fresh).toBe("novo");
    });

    it("sem sessão não trava", async () => {
      const both = await Promise.all([
        lock(null, "s", async () => "a"),
        lock(null, "s", async () => "b"),
      ]);
      expect(both).toEqual(["a", "b"]);
    });
  });

  describe("com KV", () => {
    beforeEach(() => {
      vi.stubEnv("KV_REST_API_URL", "https://kv.example");
      vi.stubEnv("KV_REST_API_TOKEN", "t");
    });

    it("SET NX com TTL e solta com o próprio token", async () => {
      redis.set.mockResolvedValue("OK");
      redis.eval.mockResolvedValue(1);
      expect(await lock("u1", "hero:a", async () => "ok")).toBe("ok");
      const [key, token, opts] = redis.set.mock.calls[0];
      expect(key).toBe("palpite:lock:u1:hero:a");
      expect(opts).toEqual({ nx: true, ex: 330 });
      expect(redis.eval).toHaveBeenCalledWith(expect.any(String), [key], [token]);
    });

    it("NX negado = ocupado, sem mexer na trava do outro", async () => {
      redis.set.mockResolvedValue(null);
      const run = vi.fn(async () => "ok");
      expect(await lock("u1", "hero:a", run)).toBe("ocupado");
      expect(run).not.toHaveBeenCalled();
      expect(redis.eval).not.toHaveBeenCalled();
    });

    it("soltar que falha uma vez tenta de novo (senão a pessoa fica travada até o TTL)", async () => {
      redis.set.mockResolvedValue("OK");
      redis.eval.mockRejectedValueOnce(new Error("timeout")).mockResolvedValue(1);
      expect(await lock("u1", "hero:a", async () => "ok")).toBe("ok");
      expect(redis.eval).toHaveBeenCalledTimes(2);
      expect(redis.eval.mock.calls[1][2]).toEqual([redis.set.mock.calls[0][1]]);
    });

    it("KV fora do ar não impede a análise", async () => {
      redis.set.mockRejectedValue(new Error("timeout"));
      redis.eval.mockRejectedValue(new Error("timeout"));
      expect(await lock("u1", "hero:a", async () => "ok")).toBe("ok");
    });
  });
});
