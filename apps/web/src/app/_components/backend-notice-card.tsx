import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card, Eyebrow } from "@/components/ui/card";
import { PageContainer, PageShell } from "@/components/ui/page-shell";
import { cn } from "@/lib/cn";

export function BackendNoticeCard({
  eyebrow,
  title,
  children,
}: {
  eyebrow: string;
  title: string;
  children: string;
}) {
  return (
    <PageShell className="py-10">
      <PageContainer max="3xl">
        <Card className="shadow-panel" padding="lg">
          <Eyebrow>{eyebrow}</Eyebrow>
          <h1 className="mt-4 text-4xl font-semibold tracking-[-0.04em]">{title}</h1>
          <p className="mt-4 max-w-2xl text-sm leading-7 text-muted">{children}</p>
          <Link className={cn(buttonVariants({ size: "lg", variant: "secondary" }), "mt-6")} href="/">
            Back to homepage
          </Link>
        </Card>
      </PageContainer>
    </PageShell>
  );
}
