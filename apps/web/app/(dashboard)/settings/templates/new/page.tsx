import { RequirePermission } from "@/components/PermissionsProvider";
import { TemplateEditor } from "@/components/emailing/TemplateEditor";

export default function NewTemplatePage() {
  return (
    <RequirePermission perm="settings:manage">
      <TemplateEditor />
    </RequirePermission>
  );
}
