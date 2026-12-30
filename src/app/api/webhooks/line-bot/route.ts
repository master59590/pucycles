import { NextResponse } from "next/server";
import { adminOrderStatusCopy } from "@/data/admin";
import { getCountry } from "@/data/commerce";
import {
  buildConfirmPaymentAskMessage,
  buildRejectPaymentAskMessage,
  getLineIntegrationStatus,
  LINE_REJECT_REASONS,
  parseLineTargetIds,
  sendLineReplyMessage,
  shortOrderCode,
  verifyLineSignature,
  type LineMessage,
} from "@/lib/line-notify";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus } from "@/types/shop";

type LineWebhookEvent = {
  type?: string;
  replyToken?: string;
  source?: {
    type?: "user" | "group" | "room";
    userId?: string;
    groupId?: string;
    roomId?: string;
  };
  message?: {
    type?: string;
    text?: string;
  };
  postback?: {
    data?: string;
  };
};

type LineWebhookBody = {
  events?: LineWebhookEvent[];
};

type LookupOrder = {
  id: string;
  order_number: string;
  customer_name: string;
  shipping_country: string;
  status: OrderStatus;
  payment_method: "bank_transfer" | "western_union";
  subtotal_thb: number | string;
  shipping_fee_thb: number | string | null;
  total_thb: number | string | null;
};

function getTargetIdFromSource(source?: LineWebhookEvent["source"]): { label: string; id: string } | null {
  if (!source) return null;
  if (source.type === "group" && source.groupId) return { label: "Group ID", id: source.groupId };
  if (source.type === "room" && source.roomId) return { label: "Room ID", id: source.roomId };
  if (source.userId) return { label: "User ID", id: source.userId };
  return null;
}

function isAuthorizedAdminChat(targetId: string): boolean {
  const configuredTargets = parseLineTargetIds();
  return configuredTargets.length > 0 && configuredTargets.includes(targetId);
}

function formatThb(amount: number): string {
  return `THB ${Math.round(amount).toLocaleString("th-TH")}`;
}

function statusLabel(status: string): string {
  return adminOrderStatusCopy[status as OrderStatus] ?? status;
}

async function replyText(replyToken: string, text: string) {
  await sendLineReplyMessage(replyToken, [{ type: "text", text }]);
}

async function replyMessages(replyToken: string, messages: LineMessage[]) {
  await sendLineReplyMessage(replyToken, messages);
}

async function findOrderByCode(
  rawCode: string,
  preferredStatuses?: OrderStatus[],
): Promise<{ order: LookupOrder | null; ambiguous?: string[] }> {
  const normalized = rawCode.trim().toUpperCase().replace(/^#/, "");
  if (!normalized || normalized.length < 3) return { order: null };

  const supabase = createAdminClient();
  const selectCols =
    "id, order_number, customer_name, shipping_country, status, payment_method, subtotal_thb, shipping_fee_thb, total_thb";

  const { data: exact } = await supabase
    .from("orders")
    .select(selectCols)
    .eq("order_number", normalized)
    .maybeSingle();

  if (exact) return { order: exact as unknown as LookupOrder };

  const { data: suffixMatches } = await supabase
    .from("orders")
    .select(selectCols)
    .ilike("order_number", `%-${normalized}`)
    .order("created_at", { ascending: false })
    .limit(10);

  const rows = (suffixMatches ?? []) as unknown as LookupOrder[];
  if (rows.length === 0) return { order: null };
  if (rows.length === 1) return { order: rows[0] };

  if (preferredStatuses?.length) {
    const eligible = rows.filter((row) => preferredStatuses.includes(row.status));
    if (eligible.length === 1) return { order: eligible[0] };
    if (eligible.length > 1) {
      return { order: null, ambiguous: eligible.map((row) => row.order_number) };
    }
  }

  return { order: null, ambiguous: rows.slice(0, 5).map((row) => row.order_number) };
}

async function handlePostback(replyToken: string, targetId: string, rawData: string) {
  if (!isAuthorizedAdminChat(targetId)) {
    await replyText(replyToken, "⚠️ แชทนี้ไม่ได้รับสิทธิ์สั่งงานแอดมิน (ID ไม่ตรงกับ LINE_ADMIN_TARGET_ID)");
    return;
  }

  const params = new URLSearchParams(rawData);
  const action = params.get("action") ?? "";
  const orderId = params.get("orderId")?.trim() ?? "";

  if (action === "cancel_prompt") {
    await replyText(replyToken, "ยกเลิกการดำเนินการแล้วครับ");
    return;
  }

  if (!orderId) {
    await replyText(replyToken, "⚠️ ข้อมูลออเดอร์ไม่ครบถ้วน");
    return;
  }

  const supabase = createAdminClient();

  if (action === "confirm_ask" || action === "reject_ask") {
    const { data, error } = await supabase
      .from("orders")
      .select("id, order_number, customer_name, status, payment_method, subtotal_thb, total_thb")
      .eq("id", orderId)
      .maybeSingle();

    if (error || !data) {
      await replyText(replyToken, `⚠️ ไม่พบออเดอร์นี้ในระบบ${error ? `: ${error.message}` : ""}`);
      return;
    }

    const order = data as {
      id: string;
      order_number: string;
      customer_name: string;
      status: OrderStatus;
      payment_method: "bank_transfer" | "western_union";
      subtotal_thb: number | string;
      total_thb: number | string | null;
    };

    if (order.status !== "payment_submitted") {
      await replyText(
        replyToken,
        `ℹ️ ออเดอร์ ${order.order_number} ไม่อยู่ในสถานะรอตรวจสลิปแล้ว\nสถานะปัจจุบัน: ${statusLabel(order.status)}`,
      );
      return;
    }

    if (action === "confirm_ask") {
      await replyMessages(
        replyToken,
        buildConfirmPaymentAskMessage({
          id: order.id,
          orderNumber: order.order_number,
          customerName: order.customer_name,
          totalThb: Number(order.total_thb ?? order.subtotal_thb),
          paymentMethod: order.payment_method,
        }),
      );
      return;
    }

    await replyMessages(
      replyToken,
      buildRejectPaymentAskMessage({
        id: order.id,
        orderNumber: order.order_number,
        customerName: order.customer_name,
      }),
    );
    return;
  }

  if (action === "confirm_do") {
    const { data, error } = await supabase.rpc("service_confirm_payment", { p_order_id: orderId });
    if (error) {
      if (error.message.includes("not waiting for payment review")) {
        await replyText(replyToken, "ℹ️ ออเดอร์นี้ถูกดำเนินการไปแล้ว หรือไม่ได้อยู่ในสถานะรอตรวจสลิปครับ");
      } else {
        await replyText(replyToken, `❌ ยืนยันการชำระเงินไม่สำเร็จ: ${error.message}`);
      }
      return;
    }
    const confirmed = (Array.isArray(data) ? data[0] : data) as
      | { order_number: string; customer_name: string; total_thb: number | string }
      | undefined;

    await replyText(
      replyToken,
      [
        "✅ ยืนยันการชำระเงินและตัดสต็อกเรียบร้อยแล้ว",
        ...(confirmed
          ? [
              `ออเดอร์: ${confirmed.order_number}`,
              `ลูกค้า: ${confirmed.customer_name}`,
              `ยอดรวม: ${formatThb(Number(confirmed.total_thb))}`,
            ]
          : []),
        "สถานะเปลี่ยนเป็น: ชำระเงินแล้ว (พร้อมจัดเตรียมสินค้า)",
      ].join("\n"),
    );
    return;
  }

  if (action === "reject_do") {
    const reasonKey = params.get("reason") ?? "";
    const preset = LINE_REJECT_REASONS[reasonKey];
    if (!preset) {
      await replyText(replyToken, "⚠️ ไม่พบเหตุผลที่เลือก");
      return;
    }

    const { data, error } = await supabase.rpc("service_reject_payment", {
      p_order_id: orderId,
      p_reason: preset.reason,
    });
    if (error) {
      if (error.message.includes("not waiting for payment review")) {
        await replyText(replyToken, "ℹ️ ออเดอร์นี้ถูกดำเนินการไปแล้ว หรือไม่ได้อยู่ในสถานะรอตรวจสลิปครับ");
      } else {
        await replyText(replyToken, `❌ ปฏิเสธสลิปไม่สำเร็จ: ${error.message}`);
      }
      return;
    }

    const rejected = (Array.isArray(data) ? data[0] : data) as
      | { order_number: string; customer_name: string }
      | undefined;

    await replyText(
      replyToken,
      [
        "❌ ปฏิเสธสลิปเรียบร้อยแล้ว",
        ...(rejected ? [`ออเดอร์: ${rejected.order_number}`, `ลูกค้า: ${rejected.customer_name}`] : []),
        `เหตุผล: ${preset.label}`,
        "สถานะกลับเป็นรอชำระเงิน ลูกค้าสามารถแนบสลิปใหม่ได้ทันทีครับ",
      ].join("\n"),
    );
  }
}

async function handleShippingQuoteCommand(replyToken: string, rawCode: string, rawAmount: string) {
  const fee = Number(rawAmount.replaceAll(",", ""));
  if (!Number.isFinite(fee) || fee < 0 || fee > 1000000) {
    await replyText(replyToken, "⚠️ กรุณาระบุค่าจัดส่งเป็นตัวเลขเงินบาทให้ถูกต้อง (0 - 1,000,000)\nตัวอย่าง: ค่าส่ง F136 1450");
    return;
  }

  const { order, ambiguous } = await findOrderByCode(rawCode, ["shipping_quote", "waiting_payment"]);
  if (ambiguous) {
    await replyText(
      replyToken,
      `⚠️ พบหลายออเดอร์ที่ลงท้ายเหมือนกัน กรุณาพิมพ์เลขออเดอร์เต็ม:\n${ambiguous.map((num) => `• ค่าส่ง ${num} ${fee}`).join("\n")}`,
    );
    return;
  }
  if (!order) {
    await replyText(replyToken, `⚠️ ไม่พบออเดอร์รหัส "${rawCode}" ในระบบครับ`);
    return;
  }
  if (order.shipping_country === "TH") {
    await replyText(replyToken, `ℹ️ ออเดอร์ ${order.order_number} เป็นออเดอร์ในประเทศไทย (คิดค่าส่งไทยอัตโนมัติอยู่แล้วครับ)`);
    return;
  }
  if (!["shipping_quote", "waiting_payment"].includes(order.status)) {
    await replyText(
      replyToken,
      `⚠️ ออเดอร์ ${order.order_number} ไม่สามารถแจ้งค่าส่งได้แล้ว\nสถานะปัจจุบัน: ${statusLabel(order.status)}`,
    );
    return;
  }

  const supabase = createAdminClient();
  const { data, error } = await supabase.rpc("service_set_shipping_quote", {
    p_order_id: order.id,
    p_shipping_fee_thb: fee,
  });

  if (error) {
    await replyText(replyToken, `❌ บันทึกค่าจัดส่งไม่สำเร็จ: ${error.message}`);
    return;
  }

  const updated = (Array.isArray(data) ? data[0] : data) as
    | {
        order_number: string;
        customer_name: string;
        shipping_country: string;
        subtotal_thb: number | string;
        shipping_fee_thb: number | string;
        total_thb: number | string;
        was_update: boolean;
      }
    | undefined;

  if (!updated) {
    await replyText(replyToken, "✅ บันทึกค่าจัดส่งต่างประเทศเรียบร้อยแล้วครับ");
    return;
  }

  const countryName = getCountry(updated.shipping_country).name;
  await replyText(
    replyToken,
    [
      updated.was_update ? "✅ อัปเดตค่าจัดส่งต่างประเทศแล้ว" : "✅ แจ้งค่าจัดส่งต่างประเทศเรียบร้อยแล้ว",
      `ออเดอร์: ${updated.order_number}`,
      `ลูกค้า: ${updated.customer_name} (${countryName})`,
      `ค่าสินค้า: ${formatThb(Number(updated.subtotal_thb))}`,
      `ค่าจัดส่ง: ${formatThb(Number(updated.shipping_fee_thb))}`,
      `ยอดรวมสุทธิ: ${formatThb(Number(updated.total_thb))}`,
      updated.was_update
        ? "ลูกค้าต้องกดยืนยันยอดใหม่อีกครั้งก่อนโอนผ่าน Western Union ครับ"
        : "ลูกค้าสามารถกดยืนยันค่าส่งและโอนผ่าน Western Union ได้เลยครับ",
    ].join("\n"),
  );
}

async function handleCustomRejectCommand(replyToken: string, rawCode: string, rawReason: string) {
  const reason = rawReason.trim();
  if (reason.length < 3 || reason.length > 500) {
    await replyText(replyToken, "⚠️ กรุณาระบุเหตุผลอย่างน้อย 3 ตัวอักษร\nตัวอย่าง: ปฏิเสธ F136 โอนขาด 200 บาท");
    return;
  }

  const { order, ambiguous } = await findOrderByCode(rawCode, ["payment_submitted"]);
  if (ambiguous) {
    await replyText(
      replyToken,
      `⚠️ พบหลายออเดอร์ที่ลงท้ายเหมือนกัน กรุณาพิมพ์เลขออเดอร์เต็ม:\n${ambiguous.map((num) => `• ปฏิเสธ ${num} ${reason}`).join("\n")}`,
    );
    return;
  }
  if (!order) {
    await replyText(replyToken, `⚠️ ไม่พบออเดอร์รหัส "${rawCode}" ในระบบครับ`);
    return;
  }
  if (order.status !== "payment_submitted") {
    await replyText(
      replyToken,
      `ℹ️ ออเดอร์ ${order.order_number} ไม่ได้อยู่ในสถานะรอตรวจสลิปครับ (สถานะปัจจุบัน: ${statusLabel(order.status)})`,
    );
    return;
  }

  const supabase = createAdminClient();
  const { error } = await supabase.rpc("service_reject_payment", {
    p_order_id: order.id,
    p_reason: reason,
  });

  if (error) {
    await replyText(replyToken, `❌ ปฏิเสธสลิปไม่สำเร็จ: ${error.message}`);
    return;
  }

  await replyText(
    replyToken,
    [
      "❌ ปฏิเสธสลิปเรียบร้อยแล้ว",
      `ออเดอร์: ${order.order_number}`,
      `ลูกค้า: ${order.customer_name}`,
      `เหตุผล: ${reason}`,
      "ลูกค้าสามารถแนบสลิปใหม่ได้ทันทีครับ",
    ].join("\n"),
  );
}

async function handleSummaryCommand(replyToken: string) {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("orders")
    .select("order_number, customer_name, shipping_country, status, subtotal_thb, total_thb")
    .in("status", ["shipping_quote", "payment_submitted", "paid", "preparing"])
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) {
    await replyText(replyToken, `⚠️ ดึงสรุปงานค้างไม่สำเร็จ: ${error.message}`);
    return;
  }

  const rows = (data ?? []) as Array<{
    order_number: string;
    customer_name: string;
    shipping_country: string;
    status: OrderStatus;
    subtotal_thb: number | string;
    total_thb: number | string | null;
  }>;

  const quoteOrders = rows.filter((r) => r.status === "shipping_quote");
  const slipOrders = rows.filter((r) => r.status === "payment_submitted");
  const packOrders = rows.filter((r) => r.status === "paid" || r.status === "preparing");

  const lines: string[] = [
    "📋 สรุปงานค้าง PUCYCLES",
    `• รอแจ้งค่าส่งต่างประเทศ: ${quoteOrders.length} รายการ`,
    `• รอตรวจสลิป: ${slipOrders.length} รายการ`,
    `• รอแพ็ก / กำลังเตรียม: ${packOrders.length} รายการ`,
  ];

  if (quoteOrders.length > 0) {
    lines.push("", "🌍 รอแจ้งค่าส่ง:");
    for (const o of quoteOrders.slice(0, 5)) {
      lines.push(`- ${shortOrderCode(o.order_number)} · ${o.customer_name} (${o.shipping_country})`);
    }
    lines.push(`พิมพ์: ค่าส่ง ${shortOrderCode(quoteOrders[0].order_number)} <บาท>`);
  }

  if (slipOrders.length > 0) {
    lines.push("", "🧾 รอตรวจสลิป:");
    for (const o of slipOrders.slice(0, 5)) {
      lines.push(`- ${shortOrderCode(o.order_number)} · ${o.customer_name} (${formatThb(Number(o.total_thb ?? o.subtotal_thb))})`);
    }
  }

  await replyText(replyToken, lines.join("\n"));
}

export async function POST(request: Request) {
  const channelSecret = process.env.LINE_CHANNEL_SECRET?.trim();
  if (!channelSecret) {
    return NextResponse.json({ error: "LINE_CHANNEL_SECRET is not configured" }, { status: 503 });
  }

  const rawBody = await request.text();
  const signature = request.headers.get("x-line-signature");

  if (!verifyLineSignature(rawBody, signature, channelSecret)) {
    return NextResponse.json({ error: "Invalid LINE signature" }, { status: 401 });
  }

  let body: LineWebhookBody;
  try {
    body = JSON.parse(rawBody) as LineWebhookBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const events = body.events ?? [];
  if (!events.length) {
    return NextResponse.json({ ok: true });
  }

  for (const event of events) {
    if (!event.replyToken) continue;

    const target = getTargetIdFromSource(event.source);
    if (!target) continue;

    try {
      if (event.type === "join") {
        await replyText(
          event.replyToken,
          [
            "สวัสดีครับ! บอทแจ้งเตือน PUCYCLES เข้ากลุ่มเรียบร้อยแล้ว",
            "",
            `${target.label}: ${target.id}`,
            "",
            "นำค่าด้านบนไปใส่ใน Vercel Env ชื่อ LINE_ADMIN_TARGET_ID ได้เลยครับ (หรือพิมพ์ คำสั่ง เพื่อดูวิธีใช้งาน)",
          ].join("\n"),
        );
        continue;
      }

      if (event.type === "postback" && event.postback?.data) {
        await handlePostback(event.replyToken, target.id, event.postback.data);
        continue;
      }

      if (event.type === "message" && event.message?.type === "text") {
        const rawText = (event.message.text ?? "").trim();
        const lower = rawText.toLowerCase();

        if (["id", "/id", "เช็คid", "เช็ค id", "groupid", "userid"].includes(lower)) {
          await replyText(
            event.replyToken,
            [
              `${target.label} ของแชทนี้คือ:`,
              target.id,
              "",
              "คัดลอกไปใส่ใน Vercel Env ชื่อ LINE_ADMIN_TARGET_ID ได้เลยครับ",
            ].join("\n"),
          );
          continue;
        }

        if (["เช็ค", "status", "/status", "สถานะ"].includes(lower)) {
          const status = getLineIntegrationStatus();
          const isMatched = isAuthorizedAdminChat(target.id);
          const missing: string[] = [];
          if (!status.channelAccessTokenSet) missing.push("LINE_CHANNEL_ACCESS_TOKEN");
          if (!status.channelSecretSet) missing.push("LINE_CHANNEL_SECRET");
          if (!status.targetIdSet) missing.push("LINE_ADMIN_TARGET_ID");
          if (!status.webhookSecretSet) missing.push("SUPABASE_WEBHOOK_SECRET");
          if (!status.serviceRoleKeySet) missing.push("SUPABASE_SERVICE_ROLE_KEY");

          await replyText(
            event.replyToken,
            [
              "สถานะการเชื่อมต่อ PUCYCLES LINE Alert",
              `• ${target.label}: ${target.id}`,
              `• แชทนี้รับแจ้งเตือน/สั่งงานได้: ${isMatched ? "✅ ใช่" : "⚠️ ยังไม่ตรงกับ LINE_ADMIN_TARGET_ID"}`,
              missing.length === 0 ? "• Env บนเซิร์ฟเวอร์: ✅ ครบทุกตัวแล้ว" : `• Env ที่ยังขาด: ${missing.join(", ")}`,
            ].join("\n"),
          );
          continue;
        }

        if (["คำสั่ง", "help", "/help"].includes(lower)) {
          await replyText(
            event.replyToken,
            [
              "📌 คำสั่งแอดมินใน LINE PUCYCLES",
              "1) แจ้ง/แก้ค่าส่งต่างประเทศ:",
              "   ค่าส่ง <4ตัวท้าย> <บาท>",
              "   เช่น ค่าส่ง F136 1450",
              "2) ยืนยัน / ปฏิเสธสลิป:",
              "   กดปุ่ม ✅ ยืนยันรับเงิน หรือ ❌ ปฏิเสธสลิป บนการ์ดสลิป",
              "   หรือพิมพ์เอง: ปฏิเสธ F136 โอนขาด 200 บาท",
              "3) ดูงานค้างทั้งหมด:",
              "   พิมพ์ ค้าง หรือ สรุป",
              "4) เช็กสถานะระบบ:",
              "   พิมพ์ เช็ค หรือ id",
            ].join("\n"),
          );
          continue;
        }

        // Admin-only commands below
        const quoteMatch = rawText.match(/^(?:ค่าส่ง|quote)\s+([a-zA-Z0-9#-]+)\s+([0-9,]+(?:\.[0-9]{1,2})?)$/i);
        if (quoteMatch) {
          if (!isAuthorizedAdminChat(target.id)) {
            await replyText(event.replyToken, "⚠️ แชทนี้ไม่ได้รับสิทธิ์สั่งงานแอดมิน");
            continue;
          }
          await handleShippingQuoteCommand(event.replyToken, quoteMatch[1], quoteMatch[2]);
          continue;
        }

        const rejectMatch = rawText.match(/^(?:ปฏิเสธ|reject)\s+([a-zA-Z0-9#-]+)\s+(.+)$/i);
        if (rejectMatch) {
          if (!isAuthorizedAdminChat(target.id)) {
            await replyText(event.replyToken, "⚠️ แชทนี้ไม่ได้รับสิทธิ์สั่งงานแอดมิน");
            continue;
          }
          await handleCustomRejectCommand(event.replyToken, rejectMatch[1], rejectMatch[2]);
          continue;
        }

        if (["ค้าง", "สรุป", "/summary", "summary"].includes(lower)) {
          if (!isAuthorizedAdminChat(target.id)) {
            await replyText(event.replyToken, "⚠️ แชทนี้ไม่ได้รับสิทธิ์ดูข้อมูลร้าน");
            continue;
          }
          await handleSummaryCommand(event.replyToken);
          continue;
        }
      }
    } catch (error) {
      console.error("LINE bot event error:", error);
    }
  }

  return NextResponse.json({ ok: true });
}
