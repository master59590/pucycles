import { NextResponse } from "next/server";
import {
  buildTestLineMessage,
  getLineIntegrationStatus,
  parseLineTargetIds,
  sendLinePushMessage,
} from "@/lib/line-notify";
import { getSiteUrl } from "@/lib/seo";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export async function POST() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const adminEmail = process.env.ADMIN_LOGIN_EMAIL?.trim().toLowerCase();

  if (!user || !adminEmail || user.app_metadata.provider !== "email" || user.email?.toLowerCase() !== adminEmail) {
    return NextResponse.json({ error: "ไม่มีสิทธิ์ผู้ดูแลระบบ" }, { status: 401 });
  }

  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (profile?.role !== "admin") {
    return NextResponse.json({ error: "ไม่มีสิทธิ์ผู้ดูแลระบบ" }, { status: 403 });
  }

  const status = getLineIntegrationStatus();
  if (!status.canSendTest) {
    const missing: string[] = [];
    if (!status.channelAccessTokenSet) missing.push("LINE_CHANNEL_ACCESS_TOKEN");
    if (!status.targetIdSet) missing.push("LINE_ADMIN_TARGET_ID");
    return NextResponse.json(
      { error: `ยังไม่ได้ตั้งค่าตัวแปรบนเซิร์ฟเวอร์: ${missing.join(", ")}` },
      { status: 400 },
    );
  }

  // Also verify SUPABASE_SERVICE_ROLE_KEY can read orders (same path as webhook)
  if (status.serviceRoleKeySet) {
    const rawKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
    const keyHint = rawKey.startsWith("sb_secret_")
      ? "sb_secret_..."
      : rawKey.startsWith("sb_publishable_")
        ? "sb_publishable_... (ผิดตัว! ต้องใช้ Secret key)"
        : rawKey.startsWith("eyJ")
          ? "JWT (eyJ...)"
          : `รูปแบบไม่รู้จัก (ยาว ${rawKey.length} ตัวอักษร)`;
    try {
      const adminClient = createAdminClient();
      const { data: checkOrders, error: checkError } = await adminClient
        .from("orders")
        .select("id")
        .limit(1);
      if (checkError) {
        return NextResponse.json(
          { error: `SUPABASE_SERVICE_ROLE_KEY (${keyHint}) อ่านข้อมูลไม่ได้: ${checkError.message}` },
          { status: 500 },
        );
      }
      if (!checkOrders || checkOrders.length === 0) {
        // Check if orders actually exist via authenticated admin session
        const { count } = await supabase.from("orders").select("id", { count: "exact", head: true });
        if ((count ?? 0) > 0) {
          return NextResponse.json(
            {
              error: `SUPABASE_SERVICE_ROLE_KEY (${keyHint}) ไม่สามารถข้าม RLS ได้ กรุณาตรวจสอบว่าใส่ Secret key (sb_secret_...) หรือ legacy service_role key ให้ถูกต้อง`,
            },
            { status: 500 },
          );
        }
      }
    } catch (error) {
      return NextResponse.json(
        { error: `ตรวจ SUPABASE_SERVICE_ROLE_KEY (${keyHint}) ไม่ผ่าน: ${error instanceof Error ? error.message : String(error)}` },
        { status: 500 },
      );
    }
  }

  const targetIds = parseLineTargetIds();
  const messages = buildTestLineMessage(getSiteUrl());

  try {
    await Promise.all(targetIds.map((targetId) => sendLinePushMessage(targetId, messages)));
    return NextResponse.json({
      ok: true,
      message: `ส่งข้อความทดสอบเข้า LINE สำเร็จ (${targetIds.length} ปลายทาง · ตรวจคีย์ Supabase ผ่านแล้ว)`,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "ส่งข้อความเข้า LINE ไม่สำเร็จ" },
      { status: 502 },
    );
  }
}
