import { PageContainer, PageShell } from "@/components/ui/page-shell";
import { ClubDirectory } from "./club-directory";

export default function MyClubsPage() {
  return (
    <PageShell className="py-10">
      <PageContainer max="5xl">
        <h1 className="mb-6 text-3xl font-semibold sm:text-4xl">My clubs</h1>
        <ClubDirectory />
      </PageContainer>
    </PageShell>
  );
}
