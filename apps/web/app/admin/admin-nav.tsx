import { ArrowLeftIcon, BookOpenIcon, ChartColumnIcon } from "lucide-react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";

export function AdminNav({ active }: { active: "usage" | "knowledge" }) {
  return (
    <nav aria-label="RAISE administration" className="flex flex-wrap items-center justify-between gap-3">
      <Link href="/" className="text-muted-foreground hover:text-foreground inline-flex items-center gap-2 text-sm">
        <ArrowLeftIcon className="size-4" /> Farmer workspace
      </Link>
      <div className="bg-muted/55 flex gap-1 rounded-xl border p-1">
        <Link
          href="/admin/usage"
          aria-current={active === "usage" ? "page" : undefined}
          className={buttonVariants({ variant: active === "usage" ? "outline" : "ghost" })}
        >
          <ChartColumnIcon /> Pilot usage
        </Link>
        <Link
          href="/admin"
          aria-current={active === "knowledge" ? "page" : undefined}
          className={buttonVariants({ variant: active === "knowledge" ? "outline" : "ghost" })}
        >
          <BookOpenIcon /> Knowledge admin
        </Link>
      </div>
    </nav>
  );
}
