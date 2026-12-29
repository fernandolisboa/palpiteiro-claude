"use client";

import { RouteError, type RouteErrorProps } from "@/components/route-error";

export default function ApostasError(props: RouteErrorProps) {
  return (
    <RouteError
      {...props}
      title="Falha ao carregar suas apostas"
      back={{ href: "/jogos", label: "Voltar pros jogos" }}
    />
  );
}
