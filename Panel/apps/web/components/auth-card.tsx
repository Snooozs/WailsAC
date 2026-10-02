import Image from "next/image";
import Link from "next/link";

export function AuthCard({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className="site-glow flex min-h-screen items-center justify-center bg-black p-4 text-white">
      <div className="w-full max-w-sm space-y-7">
        <Link href="/" className="flex items-center justify-center gap-2.5 font-display text-2xl leading-none tracking-wide">
          <Image src="/brand/wails-logo.png" alt="" width={34} height={34} className="size-[34px] object-contain" />
          WAILS <span className="text-primary">AC</span>
        </Link>
        <div className="border border-zinc-800 bg-zinc-950/90 p-7 backdrop-blur">
          <h1 className="font-display text-4xl uppercase leading-none">{title}</h1>
          {description && <p className="mt-3 text-[15px] text-zinc-400">{description}</p>}
          <div className="mt-6 space-y-4">{children}</div>
        </div>
        {footer && <div className="text-center text-sm text-zinc-400">{footer}</div>}
      </div>
    </div>
  );
}
