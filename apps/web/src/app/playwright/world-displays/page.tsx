import { notFound } from "next/navigation";
import { DisplayFixture } from "./preview";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ posters?: string }> }) {
  if (process.env.VRDEX_ENABLE_PLAYWRIGHT_FIXTURES !== "true") notFound();
  return <DisplayFixture posters={(await searchParams).posters !== "off"} />;
}
