import { OrganizationExtensionsScreen } from "@/components/organizations/org-extension-deployments";

export default async function OrganizationExtensionsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  return <OrganizationExtensionsScreen key={orgId} orgId={orgId} />;
}
