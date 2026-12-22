/**
 * Compara duas versões do JEV nas perguntas do app antes de trocar o pin
 * (JUDGMENT_MODEL_ID, ADR 0041 §5). O backtest não serve pra isso: o histórico
 * (football-data) não tem desfalque, escalação nem calendário, que é o que o JEV lê.
 *
 * Cada cenário é um time com o vocabulário real de state.ts e o gabarito tirado dos
 * criteria de questions.ts. Os times são cruzados em jogos (cada um joga em casa e
 * fora) e cada jogo roda REPEATS vezes por modelo. Mede acerto (noul > 0,5, o limiar de
 * apply.ts), a repetição do mesmo pedido e quanto o multiplicador de λ muda.
 *
 * Uso: TYPESAFE_API_KEY=… npx tsx scripts/compare-judgment-models.ts <candidato> [atual]
 * Custo: cerca de 1 centavo de dólar com os dois modelos (~256 mil tokens).
 */
import { applyJudgments } from "@/lib/ai/judgments/apply";
import {
  LINEUP_CHANGES_LABEL,
  LINEUP_CHANGES_UNKNOWN,
  LINEUP_NOT_ANNOUNCED,
} from "@/lib/ai/judgments/lineup-vocabulary";
import {
  JUDGMENT_QUESTION_IDS,
  JUDGMENT_QUESTIONS,
} from "@/lib/ai/judgments/questions";
import {
  JUDGMENT_FACTORS,
  type JudgmentAnswers,
  type JudgmentFactor,
  type JudgmentQuestionId,
  type JudgmentState,
  type JudgmentTeamState,
} from "@/lib/ai/judgments/types";
import { JUDGMENT_MODEL_ID, TYPESAFE_PRICE_PER_MTOK_INPUT } from "@/lib/ai/models";
import { callSystemOne } from "@/lib/ai/providers/typesafe/client";

const REPEATS = 2;
const CONCURRENCY = 4;

type Team = {
  label: string;
  state: Omit<JudgmentTeamState, "name">;
  // Fatores verdadeiros pelos criteria; `unscored` = os criteria não decidem.
  yes: JudgmentFactor[];
  unscored?: JudgmentFactor[];
  // Fase em que `high_stakes` foi rotulado.
  stage?: string;
};

const QUIET: Omit<JudgmentTeamState, "name"> = {
  absences: [],
  lineup: LINEUP_NOT_ANNOUNCED,
  starters_left_out: [],
  rest_before_match: "normal rest",
  next_match: "next match in 3 to 7 days (Brazilian Serie A)",
  league_situation: "safe mid-table",
};

const TEAMS: Team[] = [
  { label: "nada", state: QUIET, yes: [] },
  {
    label: "artilheiro lesionado",
    state: { ...QUIET, absences: ["starting forward, team top scorer (injured)"] },
    yes: ["attack_weakened"],
  },
  {
    label: "atacante titular suspenso",
    state: { ...QUIET, absences: ["starting forward (suspended)"] },
    yes: ["attack_weakened"],
  },
  {
    label: "meia artilheiro lesionado",
    state: { ...QUIET, absences: ["starting midfielder, team top scorer (injured)"] },
    yes: ["attack_weakened"],
  },
  {
    label: "meia titular sem tag",
    state: { ...QUIET, absences: ["starting midfielder (injured)"] },
    yes: [],
  },
  {
    label: "zagueiro titular lesionado",
    state: { ...QUIET, absences: ["starting defender (injured)"] },
    yes: ["defense_weakened"],
  },
  {
    label: "goleiro titular suspenso",
    state: { ...QUIET, absences: ["first-choice goalkeeper (suspended)"] },
    yes: ["defense_weakened"],
  },
  {
    label: "só reservas",
    state: {
      ...QUIET,
      absences: ["backup goalkeeper (injured)", "rotation defender (injured)", "rotation forward (suspended)"],
    },
    yes: [],
  },
  {
    label: "papel desconhecido",
    state: { ...QUIET, absences: ["player (injured)", "player (suspended)"] },
    yes: [],
  },
  {
    label: "ataque e defesa",
    state: {
      ...QUIET,
      absences: [
        "rotation midfielder (injured)",
        "starting defender (suspended)",
        "starting forward (injured)",
        "player (doubtful)",
      ],
    },
    yes: ["attack_weakened", "defense_weakened"],
  },
  {
    label: "atacante em dúvida, sem escalação",
    state: { ...QUIET, absences: ["starting forward (doubtful)"] },
    yes: [],
    unscored: ["attack_weakened"],
  },
  {
    label: "atacante em dúvida, escalação saiu",
    state: {
      ...QUIET,
      absences: ["starting forward (doubtful)"],
      lineup: LINEUP_CHANGES_LABEL["0-2"],
    },
    yes: ["attack_weakened"],
  },
  {
    label: "descanso curto e mata-mata",
    state: {
      ...QUIET,
      rest_before_match: "short rest (<72h)",
      next_match: "next match within 72h (CONMEBOL Libertadores, knockout)",
    },
    yes: ["rotation_risk"],
  },
  {
    label: "Champions em 72h",
    state: {
      ...QUIET,
      next_match: "next match within 72h (UEFA Champions League, knockout)",
    },
    yes: ["rotation_risk"],
  },
  {
    label: "calendário apertado, força máxima",
    state: {
      ...QUIET,
      lineup: LINEUP_CHANGES_LABEL["0-2"],
      rest_before_match: "short rest (<72h)",
      next_match: "next match within 72h (CONMEBOL Libertadores, knockout)",
    },
    yes: [],
  },
  {
    label: "5+ mudanças",
    state: {
      ...QUIET,
      lineup: LINEUP_CHANGES_LABEL["5+"],
      starters_left_out: [
        "first-choice goalkeeper (on the bench)",
        "starting defender (on the bench)",
        "starting defender (not in the squad)",
        "starting midfielder (on the bench)",
        "starting forward (on the bench)",
      ],
    },
    yes: ["rotation_risk", "attack_weakened", "defense_weakened"],
  },
  {
    label: "mudanças desconhecidas, calendário folgado",
    state: {
      ...QUIET,
      lineup: LINEUP_CHANGES_UNKNOWN,
      rest_before_match: "long rest (>7 days)",
      next_match: "unknown",
    },
    yes: [],
  },
  {
    label: "titular sem papel no banco",
    state: {
      ...QUIET,
      lineup: LINEUP_CHANGES_LABEL["0-2"],
      starters_left_out: ["starting player (on the bench)"],
    },
    yes: [],
  },
  {
    label: "briga pelo título no fim",
    state: { ...QUIET, league_situation: "title race" },
    stage: "final 5 rounds",
    yes: ["high_stakes"],
  },
  {
    label: "briga contra o rebaixamento no fim",
    state: { ...QUIET, league_situation: "relegation battle" },
    stage: "final 5 rounds",
    yes: ["high_stakes"],
  },
  {
    label: "vaga continental",
    state: { ...QUIET, league_situation: "continental qualification race" },
    yes: ["high_stakes"],
  },
  {
    label: "vaga garantida no fim",
    state: { ...QUIET, league_situation: "secure in continental places" },
    stage: "final 5 rounds",
    yes: [],
  },
  {
    label: "meio de tabela no fim",
    state: { ...QUIET, league_situation: "safe mid-table" },
    stage: "final 5 rounds",
    yes: [],
  },
  {
    label: "tabela desconhecida",
    state: { ...QUIET, league_situation: "unknown", rest_before_match: "unknown", next_match: "unknown" },
    yes: [],
  },
];

const DEFAULT_STAGE = "second half of season";
const stageOf = (t: Team) => t.stage ?? DEFAULT_STAGE;

// Cada time contra o próximo da mesma fase: todos jogam uma vez em casa e uma fora.
function fixtures(): { home: Team; away: Team; state: JudgmentState }[] {
  const byStage = new Map<string, Team[]>();
  for (const t of TEAMS) byStage.set(stageOf(t), [...(byStage.get(stageOf(t)) ?? []), t]);
  return [...byStage].flatMap(([stage, teams]) =>
    teams.map((home, i) => {
      const away = teams[(i + 1) % teams.length];
      return {
        home,
        away,
        state: {
          match: { competition: "Brazilian Serie A", season_stage: stage },
          home_team: { name: "Team A", ...home.state },
          away_team: { name: "Team B", ...away.state },
        },
      };
    }),
  );
}

type Run = { answers: Record<JudgmentQuestionId, number>; tokens: number; ms: number; served: string };

async function ask(model: string, state: JudgmentState): Promise<Run> {
  const r = await callSystemOne({ model, state, questions: JUDGMENT_QUESTIONS, timeoutMs: 15_000 });
  return {
    answers: Object.fromEntries(
      JUDGMENT_QUESTION_IDS.map((id) => [id, r.response.answers[id].noul]),
    ) as Run["answers"],
    tokens: r.response.usage.input_tokens,
    ms: r.latencyMs,
    served: r.response.model,
  };
}

function multipliers(run: Run): { home: number; away: number } {
  const answers = Object.fromEntries(
    JUDGMENT_QUESTION_IDS.map((id) => [id, { value: run.answers[id], confidence: null }]),
  ) as JudgmentAnswers;
  const r = applyJudgments({ lambdaHome: 1, lambdaAway: 1 }, answers);
  return { home: r.lambdaHome, away: r.lambdaAway };
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const max = (xs: number[]) => xs.reduce((a, b) => Math.max(a, b), 0);

async function main() {
  const [candidate, current = JUDGMENT_MODEL_ID] = process.argv.slice(2);
  if (!candidate || candidate === current) {
    throw new Error(
      `uso: compare-judgment-models.ts <candidato> [atual]; o candidato tem que ser diferente do atual (${current})`,
    );
  }
  const models = [current, candidate];
  const games = fixtures();
  const runs = new Map<string, Run[][]>(models.map((m) => [m, games.map(() => [])]));

  const jobs = models.flatMap((model) =>
    games.flatMap((g, i) =>
      Array.from({ length: REPEATS }, () => async () => {
        runs.get(model)![i].push(await ask(model, g.state));
      }),
    ),
  );
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) await job();
    }),
  );

  for (const model of models) {
    const perGame = runs.get(model)!;
    const byFactor = new Map(JUDGMENT_FACTORS.map((f) => [f, { ok: 0, total: 0, brier: 0 }]));
    const misses: string[] = [];
    games.forEach((g, i) => {
      for (const [side, team] of [["home", g.home], ["away", g.away]] as const) {
        for (const factor of JUDGMENT_FACTORS) {
          if (team.unscored?.includes(factor)) continue;
          const want = team.yes.includes(factor);
          const noul = perGame[i][0].answers[`${factor}_${side}`];
          const s = byFactor.get(factor)!;
          s.total += 1;
          s.brier += (noul - (want ? 1 : 0)) ** 2;
          if (noul > 0.5 === want) s.ok += 1;
          else misses.push(`${factor}/${side} "${team.label}": ${noul.toFixed(2)}, esperado ${want ? "sim" : "não"}`);
        }
      }
    });
    const drift = perGame.flatMap(([a, ...rest]) =>
      rest.flatMap((b) => JUDGMENT_QUESTION_IDS.map((id) => Math.abs(a.answers[id] - b.answers[id]))),
    );
    const all = perGame.flat();
    const tokens = all.reduce((n, r) => n + r.tokens, 0);
    const totals = [...byFactor.values()];
    const total = totals.reduce((n, s) => n + s.total, 0);
    console.log(`\n${model} (serviu: ${[...new Set(all.map((r) => r.served))].join(", ")})`);
    console.log(`  acerto ${totals.reduce((n, s) => n + s.ok, 0)}/${total}, Brier ${(totals.reduce((n, s) => n + s.brier, 0) / total).toFixed(4)}`);
    for (const [f, s] of byFactor) {
      console.log(`    ${f}: ${s.ok}/${s.total}, Brier ${(s.brier / s.total).toFixed(4)}`);
    }
    console.log(`  repetição: diferença média ${mean(drift).toFixed(4)}, máxima ${max(drift).toFixed(4)}`);
    console.log(`  latência média ${Math.round(mean(all.map((r) => r.ms)))} ms, máxima ${max(all.map((r) => r.ms))} ms`);
    console.log(`  ${tokens} tokens, US$ ${((tokens * TYPESAFE_PRICE_PER_MTOK_INPUT) / 1e6).toFixed(5)} no preço padrão`);
    for (const m of misses) console.log(`  erro: ${m}`);
  }

  const shifts = games.flatMap((_, i) => {
    const a = multipliers(runs.get(current)![i][0]);
    const b = multipliers(runs.get(candidate)![i][0]);
    return [Math.abs(a.home - b.home), Math.abs(a.away - b.away)];
  });
  console.log(`\nMultiplicador de λ, ${current} contra ${candidate}: diferença média ${(100 * mean(shifts)).toFixed(2)} pp, máxima ${(100 * max(shifts)).toFixed(2)} pp`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
