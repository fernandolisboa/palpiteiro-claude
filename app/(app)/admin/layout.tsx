import type { Metadata } from "next";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";

import { AdminSectionNav } from "@/components/admin/admin-section-nav";
import { getSession } from "@/lib/auth/session";

// Título de toda a área admin (#441): "Admin · Palpiteiro".
// `template` repetido aqui: um título simples no layout apaga o do layout raiz pras telas
// de dentro, e toda a área ficava com o mesmo "Admin" na aba e no leitor de tela.
export const metadata: Metadata = {
  title: { default: "Admin", template: "%s · Admin · Palpiteiro" },
};

/**
 * Gate de admin pra toda rota sob `/admin`. O middleware só exige sessão — não
 * checa role —, então um usuário whitelisted comum (role "user") passaria pela
 * UI de override de settlement, que muta outcomes passados (integridade de
 * Yield; ver CLAUDE.md). `notFound()` (em vez de redirect) não revela que a
 * rota existe. Defense-in-depth com o gate na própria action.
 */
export default async function AdminLayout({
  children,
}: {
  children: ReactNode;
}) {
  const session = await getSession();
  if (session?.user?.role !== "admin") notFound();
  return (
    <>
      <AdminSectionNav />
      {children}
    </>
  );
}
