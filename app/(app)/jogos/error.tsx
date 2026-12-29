"use client";

import { RouteError, type RouteErrorProps } from "@/components/route-error";

export default function JogosError(props: RouteErrorProps) {
  return (
    <RouteError
      {...props}
      title="Falha ao carregar jogos"
      back={{ href: "/jogos", label: "Voltar para a lista" }}
    />
  );
}
