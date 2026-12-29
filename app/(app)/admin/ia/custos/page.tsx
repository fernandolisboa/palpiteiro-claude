import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { DefinitionRow } from "@/components/admin/definition-row";
import { AdminSubTabs } from "@/components/admin/admin-sub-tabs";
import { PageHeading } from "@/components/admin/page-heading";
import {
  getCostByDay,
  getCostByModel,
  getCostByUser,
  getCostSummary,
} from "@/lib/db/queries/ai-costs";
import {
  formatCostUsd,
  formatCostUsdTotal,
  formatModelName,
} from "@/lib/format";
import { RevisitRefresh } from "@/components/revisit-refresh";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Custos da IA" };

// Assistente de IA · custos (#633; antes /admin/costs). Gateado por
// app/(app)/admin/layout.tsx (role === "admin" → notFound pra outros).
export default async function AdminCostsPage() {
  // Role checado na própria página, não só no layout: o App Router pode renderizar o
  // segmento da página sem re-rodar o layout (auditoria de segurança 2026-11-01).
  if ((await getSession())?.user?.role !== "admin") notFound();
  const [summary, byDay, byUser, byModel] = await Promise.all([
    getCostSummary(),
    getCostByDay(30),
    getCostByUser(),
    getCostByModel(),
  ]);

  return (
    <div className="bg-background text-foreground">
      <RevisitRefresh />
      <div className="mx-auto w-full max-w-reading px-6 py-8">
        <PageHeading
          title="Assistente de IA"
          subtitle="custos · gasto agregado por dia, usuário e modelo · USD"
        />
        <AdminSubTabs section="/admin/ia" current="/admin/ia/custos" />

        <section className="pb-8">
          <h2 className="pb-3 font-mono text-meta uppercase tracking-label text-muted-foreground">
            resumo
          </h2>
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-4">
            <Kpi label="total" value={formatCostUsdTotal(summary.totalUsd)} />
            <Kpi label="hoje" value={formatCostUsdTotal(summary.todayUsd)} />
            <Kpi
              label="últimos 7d"
              value={formatCostUsdTotal(summary.last7dUsd)}
            />
            <Kpi
              label="chamadas"
              value={summary.totalCalls.toLocaleString("pt-BR")}
            />
          </div>
        </section>

        <section className="pb-8">
          <h2 className="pb-3 font-mono text-meta uppercase tracking-label text-muted-foreground">
            por dia
          </h2>
          {byDay.length === 0 ? (
            <p className="text-body text-muted-foreground">
              Nenhuma chamada registrada.
            </p>
          ) : (
            <div className="rounded-md border border-border">
              {byDay.map((r) => (
                <DefinitionRow
                  key={r.day}
                  className="px-4 py-3 last:border-b-0"
                  label={
                    <span className="font-mono text-body-sm tabular-nums">
                      {formatDay(r.day)}
                    </span>
                  }
                  value={
                    <div className="flex items-center gap-4">
                      <span className="font-mono text-body-sm tabular-nums text-muted-foreground">
                        {r.calls} chamadas
                      </span>
                      <span className="font-mono text-body tabular-nums">
                        {formatCostUsd(r.totalUsd)}
                      </span>
                    </div>
                  }
                />
              ))}
            </div>
          )}
        </section>

        <section className="pb-8">
          <h2 className="pb-3 font-mono text-meta uppercase tracking-label text-muted-foreground">
            por usuário
          </h2>
          {byUser.length === 0 ? (
            <p className="text-body text-muted-foreground">
              Nenhuma chamada registrada.
            </p>
          ) : (
            <div className="rounded-md border border-border">
              {byUser.map((u) => (
                <DefinitionRow
                  key={u.userId ?? "system"}
                  wrapBelow="name"
                  className="px-4 py-3 last:border-b-0"
                  label={
                    // userId null = chamadas de sistema (JEV da base do modelo, #555).
                    <span className="text-body font-medium">
                      {u.email ?? "sistema"}
                    </span>
                  }
                  value={
                    <div className="flex shrink-0 items-center gap-4">
                      <span className="font-mono text-body-sm tabular-nums text-muted-foreground">
                        {u.calls} chamadas
                      </span>
                      <span className="font-mono text-body tabular-nums">
                        {formatCostUsd(u.totalUsd)}
                      </span>
                    </div>
                  }
                />
              ))}
            </div>
          )}
        </section>

        <section>
          <h2 className="pb-3 font-mono text-meta uppercase tracking-label text-muted-foreground">
            por modelo
          </h2>
          {byModel.length === 0 ? (
            <p className="text-body text-muted-foreground">
              Nenhuma chamada registrada.
            </p>
          ) : (
            <div className="rounded-md border border-border">
              {byModel.map((m) => (
                <DefinitionRow
                  key={m.model}
                  wrapBelow="name"
                  className="px-4 py-3 last:border-b-0"
                  label={
                    <div className="flex min-w-0 flex-col">
                      <span className="text-body font-medium">
                        {formatModelName(m.model)}
                      </span>
                      <span className="font-mono text-meta text-muted-foreground">
                        {m.model}
                      </span>
                    </div>
                  }
                  value={
                    <div className="flex shrink-0 items-center gap-4">
                      <span className="font-mono text-body-sm tabular-nums text-muted-foreground">
                        {m.calls} chamadas
                      </span>
                      <span className="font-mono text-body tabular-nums">
                        {formatCostUsd(m.totalUsd)}
                      </span>
                    </div>
                  }
                />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1 bg-background px-4 py-3">
      <span className="font-mono text-meta uppercase tracking-label text-muted-foreground">
        {label}
      </span>
      {/* outlier de escala: 16px não tem degrau (sem 14↔18); mantido literal, ADR 0029 §A.1 */}
      <span className="font-mono text-display-sm tabular-nums">{value}</span>
    </div>
  );
}

/** "2026-06-08" → "08/06" pra leitura compacta no row. */
function formatDay(day: string): string {
  const [, month, date] = day.split("-");
  if (!month || !date) return day;
  return `${date}/${month}`;
}
