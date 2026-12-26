import { AdminSettingsPanel } from "@/components/admin-settings-panel";
import { getShippingCarriers } from "@/lib/admin-convenience";
import { getAdminSettings } from "@/lib/admin-operations";
import { getLineIntegrationStatus } from "@/lib/line-notify";
import { getThaiShippingFee } from "@/lib/shop-settings";

export default async function AdminSettingsPage() {
  const [thaiShippingFeeThb, settings, carriers] = await Promise.all([getThaiShippingFee(), getAdminSettings(), getShippingCarriers()]);
  const lineStatus = getLineIntegrationStatus();
  return <AdminSettingsPanel
    thaiShippingFeeThb={thaiShippingFeeThb}
    payment={settings.payment}
    cronConfigured={settings.cronConfigured}
    lastLoginAt={settings.lastLoginAt}
    lastLoginUserAgent={settings.lastLoginUserAgent}
    carriers={carriers}
    lineStatus={lineStatus}
  />;
}
