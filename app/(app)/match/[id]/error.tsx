"use client";

import { RouteError, type RouteErrorProps } from "@/components/route-error";

export default function MatchError(props: RouteErrorProps) {
  return (
    <RouteError
      {...props}
      title="Falha ao carregar o jogo"
      back={{ href: "/jogos", label: "Voltar para a lista" }}
      topBack={{ href: "/jogos", label: "jogos" }}
    />
  );
}
