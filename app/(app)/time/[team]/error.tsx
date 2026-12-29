"use client";

import { RouteError, type RouteErrorProps } from "@/components/route-error";

export default function TeamHistoryError(props: RouteErrorProps) {
  return (
    <RouteError
      {...props}
      title="Falha ao carregar o histórico do time"
      back={{ href: "/jogos", label: "Voltar para a lista" }}
      topBack={{ href: "/jogos", label: "jogos" }}
    />
  );
}
