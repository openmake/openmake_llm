import NextLink from "next/link";
import { Link } from "@astryxdesign/core/Link";
import { getTranslations } from "next-intl/server";
import { Card, CardContent, PageBody, PageHeader } from "@/components/ui/primitives";
import { OrgExtensionDeploymentsPanel } from "@/components/organizations/org-extension-deployments";

export default async function OrganizationExtensionsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const t = await getTranslations("orgExtensionDeployments");
  return (
    <>
      <PageHeader title={t("title")} actions={<Link as={NextLink} href="/settings?tab=general">{t("organizationSettings")}</Link>} />
      <PageBody>
        <Card>
          <CardContent>
            <OrgExtensionDeploymentsPanel key={orgId} orgId={orgId} />
          </CardContent>
        </Card>
      </PageBody>
    </>
  );
}
