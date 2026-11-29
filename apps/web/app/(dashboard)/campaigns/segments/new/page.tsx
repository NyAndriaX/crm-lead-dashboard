import { RequirePermission } from "@/components/PermissionsProvider";
import { Suspense } from "react";
import { SegmentEditor } from "@/components/campaigns/SegmentEditor";

export default function NewSegmentPage() {
  return (
    <RequirePermission perm="campaigns:write">
      <Suspense>
      <SegmentEditor />
    </Suspense>
    </RequirePermission>
  );
}
