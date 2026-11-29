import { RequirePermission } from "@/components/PermissionsProvider";
import { Suspense } from "react";
import { CampaignWizard } from "@/components/campaigns/CampaignWizard";

export default function NewCampaignPage() {
  return (
    <RequirePermission perm="campaigns:write">
      <Suspense>
      <CampaignWizard />
    </Suspense>
    </RequirePermission>
  );
}
