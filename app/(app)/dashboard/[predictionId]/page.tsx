import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";

import { PredictionDetail } from "@/components/dashboard/prediction-detail";
import { auth } from "@/auth";
import { getRequestTimeZone } from "@/lib/server/request-timezone";
import { resolveBackHref } from "@/lib/view/back-href";
import { getClosingSnapshotForDetail } from "@/lib/db/queries/clv-snapshots";
import { getPredictionDetailForUser } from "@/lib/db/queries/dashboard";
import { toPredictionDetailView } from "@/lib/view/dashboard";
import { firstParams, type RawSearchParams } from "@/lib/view/search-params";
import { RevisitRefresh } from "@/components/revisit-refresh";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Análise" };

type PageProps = {
  params: Promise<{ predictionId: string }>;
  searchParams: Promise<RawSearchParams<"back">>;
};

export default async function PredictionDetailPage({
  params,
  searchParams,
}: PageProps) {
  const { predictionId } = await params;
  // "Voltar" preserva os filtros do dashboard via o param `back` (validado).
  const backHref = resolveBackHref(
    firstParams(await searchParams).back,
    "/dashboard",
  );

  const session = await auth();
  if (!session?.user?.id) redirect("/signin");

  // Id fora do formato uuid não vai ao banco (o Postgres lançaria): 404, como no jogo.
  if (!z.uuid().safeParse(predictionId).success) notFound();

  // Scoped por userId: predição de outro usuário → null → 404.
  const detail = await getPredictionDetailForUser(predictionId, session.user.id);
  if (!detail) notFound();

  // CLV (#180): closing line da seleção escolhida (null em pass / sem marketId /
  // sem captura perto do KO → CLV "—" na view).
  const closing = await getClosingSnapshotForDetail(detail.prediction);

  // Gate explícito: só admin vê os payloads brutos (protege o system prompt).
  // NÃO confiar no middleware pra isso — o check é aqui, no servidor.
  const isAdmin = session.user.role === "admin";
  const view = toPredictionDetailView(detail, {
    includeRawPayloads: isAdmin,
    closing,
    timeZone: await getRequestTimeZone(),
  });

  return (
    <>
      <RevisitRefresh />
      <PredictionDetail view={view} backHref={backHref} />
    </>
  );
}
