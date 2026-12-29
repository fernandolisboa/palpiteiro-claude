"use client";

import { RouteError, type RouteErrorProps } from "@/components/route-error";

export default function BolaoDetailError(props: RouteErrorProps) {
  return (
    <RouteError
      {...props}
      title="Falha ao carregar o bolão"
      back={{ href: "/bolao", label: "Voltar pros bolões" }}
    />
  );
}
