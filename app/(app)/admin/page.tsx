import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { IntentLink } from "@/components/intent-link";
import { ChevronRight } from "lucide-react";

import { PageHeading } from "@/components/admin/page-heading";
import { ADMIN_SECTIONS } from "@/lib/nav/menu";
import { RevisitRefresh } from "@/components/revisit-refresh";

export const dynamic = "force-dynamic";

// Gateado por app/(app)/admin/layout.tsx (role === "admin" → notFound pra outros).
// Índice do admin; as mesmas seções estão no menu "admin" do header e na faixa de
// abas do layout (lib/nav/menu.ts).
function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export default async function AdminIndexPage() {
  // Role checado na própria página, não só no layout: o App Router pode renderizar o
  // segmento da página sem re-rodar o layout (auditoria de segurança 2026-11-01).
  if ((await getSession())?.user?.role !== "admin") notFound();
  return (
    <div className="bg-background text-foreground">
      <RevisitRefresh />
      <div className="mx-auto w-full max-w-reading px-6 py-8">
        <PageHeading
          title="Admin"
          subtitle="painel · acesso restrito a administradores"
        />

        <nav aria-label="Áreas do admin" className="border-border rounded-md border">
          {ADMIN_SECTIONS.map((section) => (
            <IntentLink
              key={section.href}
              href={section.href}
              className="border-border hover:bg-surface-2 flex items-center justify-between gap-4 border-b px-4 py-3 transition-colors last:border-b-0 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
            >
              <div className="flex flex-col">
                <span className="text-body font-medium">{capitalize(section.label)}</span>
                <span className="text-muted-foreground font-mono text-meta">
                  {section.description}
                </span>
              </div>
              <ChevronRight className="text-muted-foreground size-3.5 shrink-0" />
            </IntentLink>
          ))}
        </nav>
      </div>
    </div>
  );
}
