"use client";

import { IntentLink } from "@/components/intent-link";
import { TriangleAlert } from "lucide-react";

import { useRouteError, type RouteErrorProps } from "@/components/route-error";
import { Button } from "@/components/ui/button";

export default function DashboardError(props: RouteErrorProps) {
  const { error } = props;
  const { retry, retrying, message } = useRouteError(props);

  return (
    <div className="bg-background text-foreground">
      <div className="mx-auto flex max-w-narrow flex-col items-center gap-4 px-6 py-24 text-center">
        <span className="text-warn-fg">
          <TriangleAlert className="size-9" strokeWidth={1.25} />
        </span>
        <h1 className="text-display-sm font-medium tracking-tight">
          Falha ao carregar o dashboard
        </h1>
        <p className="text-body text-muted-foreground">
          <span role="status">{message}</span>
          {error.digest ? (
            <code className="block pt-1 font-mono text-meta text-muted-foreground">
              {error.digest}
            </code>
          ) : null}
        </p>
        <div className="flex items-center gap-3 pt-2">
          <Button onClick={retry} disabled={retrying} size="sm">
            {retrying ? "Tentando…" : "Tentar novamente"}
          </Button>
          <IntentLink
            href="/jogos"
            className="rounded-sm text-body text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            Início
          </IntentLink>
        </div>
      </div>
    </div>
  );
}
