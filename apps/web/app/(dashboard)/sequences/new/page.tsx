import { RequirePermission } from "@/components/PermissionsProvider";
import { SequenceBuilder } from "@/components/sequences/SequenceBuilder";

export default function NewSequencePage() {
  return (
    <RequirePermission perm="sequences:manage">
      <SequenceBuilder />
    </RequirePermission>
  );
}
