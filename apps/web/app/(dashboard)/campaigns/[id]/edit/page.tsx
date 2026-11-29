import { RequirePermission } from "@/components/PermissionsProvider";
import { Suspense } from "react";
import { CampaignWizard } from "@/components/campaigns/CampaignWizard";

export default async function EditCampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <RequirePermission perm="campaigns:write">
      <Suspense>
      <CampaignWizard campaignId={id} />
    </Suspense>
    </RequirePermission>
  );
}
