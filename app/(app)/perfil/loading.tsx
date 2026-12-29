import { PageContainer } from "@/components/page-container";
import { PageHeaderSkeleton } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";

export default function PerfilLoading() {
  return (
    <div className="bg-background text-foreground">
      <PageContainer width="reading">
        <PageHeaderSkeleton title="Perfil" description />
        <div className="flex flex-col gap-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex flex-col gap-2">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-9 w-full max-w-aside" />
            </div>
          ))}
          <Skeleton className="h-9 w-20" />
        </div>
        <div className="mt-10 flex flex-col gap-4 border-t border-border pt-8">
          <Skeleton className="h-7 w-52" />
          <Skeleton className="h-9 w-full max-w-aside" />
          <Skeleton className="h-9 w-20" />
        </div>
      </PageContainer>
    </div>
  );
}
