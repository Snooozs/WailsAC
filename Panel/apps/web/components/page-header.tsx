import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  description,
  actions,
  bleed = false,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  bleed?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-start justify-between gap-4 border-b py-5",
        bleed && "px-4 md:px-6"
      )}
    >
      <div className="space-y-1">
        <h1 className="page-title">{title}</h1>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}
