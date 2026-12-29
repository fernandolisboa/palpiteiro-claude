"use client";

import { RouteError, type RouteErrorProps } from "@/components/route-error";

export default function PerfilError(props: RouteErrorProps) {
  return (
    <RouteError
      {...props}
      title="Falha ao carregar o perfil"
      back={{ href: "/jogos", label: "Voltar pros jogos" }}
    />
  );
}
