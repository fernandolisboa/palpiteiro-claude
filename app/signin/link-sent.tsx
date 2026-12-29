import { IntentLink } from "@/components/intent-link";
import { Button } from "@/components/ui/button";

/** Estado do /signin depois de pedir o link por e-mail (#689). */
export function LinkSent({ retryHref }: { retryHref: string }) {
  return (
    <div className="flex flex-col gap-6">
      <div role="status" className="flex flex-col gap-1.5">
        <h1 className="text-display-sm font-semibold tracking-tight">
          Confira seu e-mail
        </h1>
        <p className="text-body text-muted-foreground tracking-tight">
          Enviamos um link de acesso. Ele vale por 24 horas e só funciona uma
          vez. Se não chegar em alguns minutos, veja a pasta de spam.
        </p>
      </div>
      <Button asChild variant="outline" className="w-full">
        <IntentLink href={retryHref}>Voltar e usar outro e-mail</IntentLink>
      </Button>
    </div>
  );
}
