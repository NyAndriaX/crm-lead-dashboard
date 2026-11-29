import { RequirePermission } from "@/components/PermissionsProvider";
import { TemplateEditor } from "@/components/emailing/TemplateEditor";

export default async function EditTemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <RequirePermission perm="settings:manage">
      <TemplateEditor templateId={id} />
    </RequirePermission>
  );
}
