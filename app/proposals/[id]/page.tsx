import { ProposalsPage } from "@/components/budget/ProposalsPage";

export default async function Page({ params }: PageProps<"/proposals/[id]">) {
  const { id } = await params;
  return <ProposalsPage proposalId={id} />;
}
