import "server-only";

import crypto from "node:crypto";
import { getCountry } from "@/data/commerce";

export const SUPPORTED_LINE_NOTIFICATION_KINDS = [
  "new_order",
  "shipping_quote_accepted",
  "payment_submitted",
  "cancelled",
] as const;

export type LineNotificationKind = (typeof SUPPORTED_LINE_NOTIFICATION_KINDS)[number];

export type LineIntegrationStatus = {
  channelAccessTokenSet: boolean;
  channelSecretSet: boolean;
  targetIdSet: boolean;
  targetCount: number;
  webhookSecretSet: boolean;
  serviceRoleKeySet: boolean;
  canSendTest: boolean;
  fullyConfigured: boolean;
};

export type LineOrderPayload = {
  id: string;
  orderNumber: string;
  status: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  countryCode: string;
  city: string;
  postalCode: string;
  subtotalThb: number;
  shippingFeeThb: number | null;
  totalThb: number | null;
  paymentMethod: "bank_transfer" | "western_union";
  totalWeightGrams: number;
  items: Array<{
    name: string;
    sku: string;
    quantity: number;
    unitPriceThb: number;
  }>;
  proofUrl: string | null;
  cancelActorLabel?: string | null;
};

export type LineMessage = Record<string, unknown>;

export const LINE_REJECT_REASONS: Record<string, { label: string; reason: string }> = {
  amount: {
    label: "ยอดเงินไม่ตรงกับยอดสั่งซื้อ",
    reason: "Amount does not match the order total / ยอดเงินไม่ตรงกับยอดคำสั่งซื้อ",
  },
  blurry: {
    label: "รูปสลิปไม่ชัดหรือไม่ครบถ้วน",
    reason: "Receipt image is unclear or incomplete / รูปสลิปไม่ชัดหรือไม่ครบถ้วน",
  },
  account: {
    label: "บัญชีปลายทางไม่ถูกต้อง",
    reason: "Recipient account details do not match / บัญชีปลายทางหรือผู้รับไม่ถูกต้อง",
  },
  not_received: {
    label: "ยังไม่พบยอดเงินเข้าบัญชี",
    reason: "Payment has not been received yet / ยังไม่พบยอดเงินเข้าบัญชี",
  },
};

export function shortOrderCode(orderNumber: string): string {
  const parts = orderNumber.trim().split("-");
  return parts[parts.length - 1] || orderNumber;
}

export function isSupportedLineKind(kind: string): kind is LineNotificationKind {
  return (SUPPORTED_LINE_NOTIFICATION_KINDS as readonly string[]).includes(kind);
}

export function parseLineTargetIds(): string[] {
  const raw = process.env.LINE_ADMIN_TARGET_ID ?? "";
  return raw
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

export function getLineIntegrationStatus(): LineIntegrationStatus {
  const channelAccessTokenSet = Boolean(process.env.LINE_CHANNEL_ACCESS_TOKEN?.trim());
  const channelSecretSet = Boolean(process.env.LINE_CHANNEL_SECRET?.trim());
  const targets = parseLineTargetIds();
  const targetIdSet = targets.length > 0;
  const webhookSecretSet = Boolean(process.env.SUPABASE_WEBHOOK_SECRET?.trim());
  const serviceRoleKeySet = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());

  return {
    channelAccessTokenSet,
    channelSecretSet,
    targetIdSet,
    targetCount: targets.length,
    webhookSecretSet,
    serviceRoleKeySet,
    canSendTest: channelAccessTokenSet && targetIdSet,
    fullyConfigured:
      channelAccessTokenSet &&
      channelSecretSet &&
      targetIdSet &&
      webhookSecretSet &&
      serviceRoleKeySet,
  };
}

export function verifyLineSignature(rawBody: string, signature: string | null, channelSecret: string): boolean {
  if (!signature || !channelSecret) return false;
  const expected = crypto.createHmac("sha256", channelSecret).update(rawBody, "utf8").digest("base64");
  const receivedBuf = Buffer.from(signature, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (receivedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(receivedBuf, expectedBuf);
}

export function verifyWebhookSecret(received: string | null, expected: string): boolean {
  if (!received || !expected) return false;
  const receivedBuf = Buffer.from(received, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (receivedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(receivedBuf, expectedBuf);
}

async function callLineApi(path: string, body: Record<string, unknown>): Promise<void> {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN?.trim();
  if (!token) throw new Error("ยังไม่ได้ตั้งค่า LINE_CHANNEL_ACCESS_TOKEN");

  const response = await fetch(`https://api.line.me/v2/bot/message/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const json = (await response.json()) as { message?: string; details?: Array<{ message?: string; property?: string }> };
      const extra = json.details?.map((d) => `${d.property ?? ""}: ${d.message ?? ""}`.trim()).filter(Boolean).join("; ");
      detail = [json.message, extra].filter(Boolean).join(" — ") || detail;
    } catch {
      // ignore non-json error response
    }
    throw new Error(`LINE API error: ${detail}`);
  }
}

export async function sendLinePushMessage(targetId: string, messages: LineMessage[]): Promise<void> {
  await callLineApi("push", { to: targetId, messages });
}

export async function sendLineReplyMessage(replyToken: string, messages: LineMessage[]): Promise<void> {
  await callLineApi("reply", { replyToken, messages });
}

function safeText(value: string | null | undefined, fallback = "-"): string {
  const trimmed = (value ?? "").trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

function formatThb(amount: number): string {
  return `THB ${Math.round(amount).toLocaleString("th-TH")}`;
}

function formatWeightKg(grams: number): string {
  if (!Number.isFinite(grams) || grams <= 0) return "ยังไม่ระบุน้ำหนัก";
  return `${(grams / 1000).toFixed(2)} kg`;
}

function isValidHttpsUrl(url: string | null | undefined): url is string {
  return Boolean(url && url.startsWith("https://") && url.length <= 2000);
}

function isValidActionUrl(url: string | null | undefined): url is string {
  return Boolean(url && (url.startsWith("https://") || url.startsWith("http://")) && url.length <= 1000);
}

function row(label: string, value: string, boldValue = false) {
  return {
    type: "box",
    layout: "baseline",
    spacing: "sm",
    contents: [
      { type: "text", text: safeText(label), color: "#6B7280", size: "xs", flex: 3, wrap: true },
      {
        type: "text",
        text: safeText(value),
        color: "#111827",
        size: "sm",
        weight: boldValue ? "bold" : "regular",
        flex: 6,
        wrap: true,
      },
    ],
  };
}

export function buildOrderLineMessages(
  kind: LineNotificationKind,
  order: LineOrderPayload,
  siteUrl: string,
): LineMessage[] {
  const isThai = order.countryCode === "TH";
  const country = getCountry(order.countryCode);
  const countryLabel = isThai ? "ประเทศไทย (TH)" : `${country.name} (${order.countryCode})`;
  const paymentLabel = order.paymentMethod === "bank_transfer" ? "โอนผ่านธนาคารไทย" : "Western Union";
  const cleanSiteUrl = siteUrl.replace(/\/$/, "");
  const adminOrderUrl = `${cleanSiteUrl}/admin/orders?order=${encodeURIComponent(order.id)}`;

  const headerMap: Record<LineNotificationKind, { bg: string; badge: string; title: string; alt: string; cta: string }> = {
    new_order: isThai
      ? {
          bg: "#1F2937",
          badge: "🇹🇭 ออเดอร์ใหม่ (ในประเทศ)",
          title: order.orderNumber,
          alt: `ออเดอร์ใหม่ ${order.orderNumber} · ${order.customerName} (${formatThb(order.totalThb ?? order.subtotalThb)})`,
          cta: "เปิดดูออเดอร์",
        }
      : {
          bg: "#C2410C",
          badge: "🌍 ออเดอร์ต่างประเทศ · ต้องแจ้งค่าส่ง",
          title: order.orderNumber,
          alt: `ออเดอร์ต่างประเทศใหม่ ${order.orderNumber} (${country.name}) · รอแจ้งค่าส่ง`,
          cta: "แจ้งค่าจัดส่งในระบบ",
        },
    shipping_quote_accepted: {
      bg: "#15803D",
      badge: "✅ ลูกค้าต่างชาติยอมรับค่าส่งแล้ว",
      title: order.orderNumber,
      alt: `ลูกค้ายอมรับค่าส่งแล้ว ${order.orderNumber} · ยอดรวม ${formatThb(order.totalThb ?? order.subtotalThb)}`,
      cta: "เปิดดูออเดอร์",
    },
    payment_submitted: {
      bg: "#1D4ED8",
      badge: "🧾 ลูกค้าแนบสลิปโอนเงินแล้ว",
      title: order.orderNumber,
      alt: `แนบสลิปแล้ว ${order.orderNumber} · ยอด ${formatThb(order.totalThb ?? order.subtotalThb)}`,
      cta: "ตรวจสลิปและยืนยัน",
    },
    cancelled: {
      bg: "#B91C1C",
      badge: "❌ ออเดอร์ถูกยกเลิก",
      title: order.orderNumber,
      alt: `ยกเลิกออเดอร์ ${order.orderNumber} · ${order.customerName}`,
      cta: "เปิดดูออเดอร์",
    },
  };

  const theme = headerMap[kind];
  const bodyContents: Record<string, unknown>[] = [
    row("ลูกค้า", order.customerName, true),
    ...(order.customerEmail ? [row("อีเมล", order.customerEmail)] : []),
    row("ประเทศ", isThai ? countryLabel : `${countryLabel} · ${safeText(order.city)} ${safeText(order.postalCode)}`),
    row("ชำระเงิน", paymentLabel),
  ];

  if (kind === "new_order" && !isThai) {
    bodyContents.push(row("น้ำหนักรวม", formatWeightKg(order.totalWeightGrams), true));
  }

  if (kind === "cancelled" && order.cancelActorLabel) {
    bodyContents.push(row("สาเหตุ", order.cancelActorLabel, true));
  }

  // Item summary for new_order
  if (kind === "new_order" && order.items.length > 0) {
    const visibleItems = order.items.slice(0, 6);
    const remaining = order.items.length - visibleItems.length;
    bodyContents.push({ type: "separator", margin: "md" });
    bodyContents.push({
      type: "text",
      text: `รายการสินค้า (${order.items.reduce((sum, item) => sum + item.quantity, 0)} ชิ้น)`,
      size: "xs",
      weight: "bold",
      color: "#374151",
      margin: "md",
    });
    for (const item of visibleItems) {
      bodyContents.push({
        type: "box",
        layout: "baseline",
        spacing: "sm",
        margin: "xs",
        contents: [
          { type: "text", text: safeText(`${item.name} x${item.quantity}`), size: "xs", color: "#111827", flex: 7, wrap: true },
          { type: "text", text: formatThb(item.unitPriceThb * item.quantity), size: "xs", color: "#374151", align: "end", flex: 3 },
        ],
      });
    }
    if (remaining > 0) {
      bodyContents.push({
        type: "text",
        text: `...และอีก ${remaining} รายการ`,
        size: "xs",
        color: "#6B7280",
        margin: "xs",
      });
    }
  }

  // Price summary
  bodyContents.push({ type: "separator", margin: "md" });
  bodyContents.push({
    type: "box",
    layout: "vertical",
    margin: "md",
    spacing: "xs",
    contents: [
      row("ค่าสินค้า", formatThb(order.subtotalThb)),
      row("ค่าจัดส่ง", order.shippingFeeThb === null ? "รอแอดมินแจ้ง (THB)" : formatThb(order.shippingFeeThb)),
      row(
        kind === "payment_submitted" ? "ยอดที่ต้องเข้า" : "ยอดรวม",
        order.totalThb === null ? "สรุปหลังแจ้งค่าส่ง" : formatThb(order.totalThb),
        true,
      ),
    ],
  });

  if (kind === "new_order" && !isThai) {
    const code = shortOrderCode(order.orderNumber);
    bodyContents.push({
      type: "box",
      layout: "vertical",
      backgroundColor: "#FFF7ED",
      cornerRadius: "md",
      paddingAll: "10px",
      margin: "md",
      contents: [
        {
          type: "text",
          text: `💬 แจ้งค่าส่งในแชทนี้ได้เลย พิมพ์:\nค่าส่ง ${code} 1450`,
          size: "xs",
          color: "#9A3412",
          weight: "bold",
          wrap: true,
        },
      ],
    });
  } else if (kind === "shipping_quote_accepted") {
    bodyContents.push({
      type: "text",
      text: "ลูกค้าตกลงค่าจัดส่งแล้ว และกำลังดำเนินการโอนเงินผ่าน Western Union",
      size: "xs",
      color: "#15803D",
      margin: "md",
      wrap: true,
    });
  } else if (kind === "cancelled") {
    bodyContents.push({
      type: "text",
      text: "ระบบคืนยอดจองสินค้ากลับเข้าสต็อกเรียบร้อยแล้ว",
      size: "xs",
      color: "#6B7280",
      margin: "md",
      wrap: true,
    });
  }

  const footerContents: Record<string, unknown>[] = [];
  if (kind === "payment_submitted") {
    footerContents.push({
      type: "box",
      layout: "horizontal",
      spacing: "sm",
      contents: [
        {
          type: "button",
          style: "primary",
          color: "#15803D",
          height: "sm",
          action: {
            type: "postback",
            label: "✅ ยืนยันรับเงิน",
            data: `action=confirm_ask&orderId=${order.id}`,
          },
        },
        {
          type: "button",
          style: "primary",
          color: "#B91C1C",
          height: "sm",
          action: {
            type: "postback",
            label: "❌ ปฏิเสธสลิป",
            data: `action=reject_ask&orderId=${order.id}`,
          },
        },
      ],
    });
    if (isValidHttpsUrl(order.proofUrl)) {
      footerContents.push({
        type: "button",
        style: "secondary",
        height: "sm",
        action: {
          type: "uri",
          label: "เปิดดูรูปสลิปเต็ม",
          uri: order.proofUrl,
        },
      });
    }
    if (isValidActionUrl(adminOrderUrl)) {
      footerContents.push({
        type: "button",
        style: "link",
        height: "sm",
        action: {
          type: "uri",
          label: "เปิดจัดการในหน้าเว็บ",
          uri: adminOrderUrl,
        },
      });
    }
  } else if (isValidActionUrl(adminOrderUrl)) {
    footerContents.push({
      type: "button",
      style: "primary",
      color: theme.bg,
      height: "sm",
      action: {
        type: "uri",
        label: theme.cta,
        uri: adminOrderUrl,
      },
    });
  }

  const bubble: Record<string, unknown> = {
    type: "bubble",
    size: "mega",
    header: {
      type: "box",
      layout: "vertical",
      backgroundColor: theme.bg,
      paddingAll: "14px",
      spacing: "xs",
      contents: [
        { type: "text", text: theme.badge, color: "#FFFFFF", size: "xs", weight: "bold", wrap: true },
        { type: "text", text: safeText(theme.title), color: "#FFFFFF", size: "lg", weight: "bold", wrap: true },
      ],
    },
    body: {
      type: "box",
      layout: "vertical",
      spacing: "sm",
      paddingAll: "16px",
      contents: bodyContents,
    },
  };

  if (kind === "payment_submitted" && isValidHttpsUrl(order.proofUrl)) {
    bubble.hero = {
      type: "image",
      url: order.proofUrl,
      size: "full",
      aspectRatio: "4:3",
      aspectMode: "cover",
      action: {
        type: "uri",
        uri: order.proofUrl,
      },
    };
  }

  if (footerContents.length > 0) {
    bubble.footer = {
      type: "box",
      layout: "vertical",
      spacing: "sm",
      paddingAll: "12px",
      contents: footerContents,
    };
  }

  return [
    {
      type: "flex",
      altText: theme.alt.slice(0, 400),
      contents: bubble,
    },
  ];
}

export function buildTestLineMessage(siteUrl: string): LineMessage[] {
  const cleanSiteUrl = siteUrl.replace(/\/$/, "");
  const adminUrl = `${cleanSiteUrl}/admin/orders`;
  const nowStr = new Intl.DateTimeFormat("th-TH", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Bangkok",
  }).format(new Date());

  const bubble: Record<string, unknown> = {
    type: "bubble",
    header: {
      type: "box",
      layout: "vertical",
      backgroundColor: "#15803D",
      paddingAll: "14px",
      spacing: "xs",
      contents: [
        { type: "text", text: "✅ ทดสอบการเชื่อมต่อสำเร็จ", color: "#FFFFFF", size: "xs", weight: "bold" },
        { type: "text", text: "PUCYCLES LINE Alert", color: "#FFFFFF", size: "lg", weight: "bold" },
      ],
    },
    body: {
      type: "box",
      layout: "vertical",
      spacing: "sm",
      paddingAll: "16px",
      contents: [
        {
          type: "text",
          text: "ระบบแจ้งเตือนอัตโนมัติพร้อมทำงานแล้ว แจ้งเตือน 4 เหตุการณ์:",
          size: "sm",
          color: "#111827",
          wrap: true,
        },
        {
          type: "text",
          text: "• ออเดอร์ใหม่ (ไทย / ต่างประเทศ + น้ำหนักรวม)\n• ลูกค้าต่างชาติยอมรับค่าจัดส่ง\n• ลูกค้าแนบสลิปโอนเงิน\n• ออเดอร์ถูกยกเลิก",
          size: "xs",
          color: "#374151",
          wrap: true,
        },
        row("เวลาทดสอบ", nowStr),
      ],
    },
  };

  if (isValidActionUrl(adminUrl)) {
    bubble.footer = {
      type: "box",
      layout: "vertical",
      paddingAll: "12px",
      contents: [
        {
          type: "button",
          style: "primary",
          color: "#111827",
          height: "sm",
          action: {
            type: "uri",
            label: "เปิดหน้าจัดการออเดอร์",
            uri: adminUrl,
          },
        },
      ],
    };
  }

  return [
    {
      type: "flex",
      altText: "ทดสอบการเชื่อมต่อระบบแจ้งเตือน LINE ของ PUCYCLES สำเร็จ",
      contents: bubble,
    },
  ];
}

export function buildConfirmPaymentAskMessage(order: {
  id: string;
  orderNumber: string;
  customerName: string;
  totalThb: number;
  paymentMethod: "bank_transfer" | "western_union";
}): LineMessage[] {
  const paymentLabel = order.paymentMethod === "bank_transfer" ? "โอนผ่านธนาคารไทย" : "Western Union";
  return [
    {
      type: "flex",
      altText: `ยืนยันการรับเงินออเดอร์ ${order.orderNumber} ยอด ${formatThb(order.totalThb)} หรือไม่?`,
      contents: {
        type: "bubble",
        header: {
          type: "box",
          layout: "vertical",
          backgroundColor: "#15803D",
          paddingAll: "14px",
          spacing: "xs",
          contents: [
            { type: "text", text: "⚠️ ยืนยันการรับเงิน", color: "#FFFFFF", size: "xs", weight: "bold" },
            { type: "text", text: safeText(order.orderNumber), color: "#FFFFFF", size: "md", weight: "bold", wrap: true },
          ],
        },
        body: {
          type: "box",
          layout: "vertical",
          spacing: "sm",
          paddingAll: "16px",
          contents: [
            row("ลูกค้า", order.customerName, true),
            row("ช่องทาง", paymentLabel),
            row("ยอดรับเงิน", formatThb(order.totalThb), true),
            {
              type: "text",
              text: "เมื่อกดยืนยัน ระบบจะเปลี่ยนสถานะเป็น \"ชำระเงินแล้ว\" และตัดสต็อกสินค้าทันที",
              size: "xs",
              color: "#6B7280",
              margin: "md",
              wrap: true,
            },
          ],
        },
        footer: {
          type: "box",
          layout: "horizontal",
          spacing: "sm",
          paddingAll: "12px",
          contents: [
            {
              type: "button",
              style: "secondary",
              height: "sm",
              action: {
                type: "postback",
                label: "ยกเลิก",
                data: `action=cancel_prompt&orderId=${order.id}`,
              },
            },
            {
              type: "button",
              style: "primary",
              color: "#15803D",
              height: "sm",
              action: {
                type: "postback",
                label: "✅ ยืนยันเลย",
                data: `action=confirm_do&orderId=${order.id}`,
              },
            },
          ],
        },
      },
    },
  ];
}

export function buildRejectPaymentAskMessage(order: {
  id: string;
  orderNumber: string;
  customerName: string;
}): LineMessage[] {
  const code = shortOrderCode(order.orderNumber);
  const reasonButtons = Object.entries(LINE_REJECT_REASONS).map(([key, item]) => ({
    type: "button",
    style: "secondary",
    height: "sm",
    action: {
      type: "postback",
      label: item.label,
      data: `action=reject_do&orderId=${order.id}&reason=${key}`,
    },
  }));

  return [
    {
      type: "flex",
      altText: `เลือกเหตุผลปฏิเสธสลิปออเดอร์ ${order.orderNumber}`,
      contents: {
        type: "bubble",
        header: {
          type: "box",
          layout: "vertical",
          backgroundColor: "#B91C1C",
          paddingAll: "14px",
          spacing: "xs",
          contents: [
            { type: "text", text: "❌ ปฏิเสธหลักฐานการโอน", color: "#FFFFFF", size: "xs", weight: "bold" },
            { type: "text", text: safeText(order.orderNumber), color: "#FFFFFF", size: "md", weight: "bold", wrap: true },
          ],
        },
        body: {
          type: "box",
          layout: "vertical",
          spacing: "sm",
          paddingAll: "16px",
          contents: [
            row("ลูกค้า", order.customerName, true),
            {
              type: "text",
              text: "กดเลือกเหตุผลด้านล่าง (ลูกค้าจะเห็นเหตุผลและแนบสลิปใหม่ได้):",
              size: "xs",
              color: "#374151",
              wrap: true,
            },
            {
              type: "text",
              text: `หรือพิมพ์เหตุผลเอง: ปฏิเสธ ${code} โอนขาด 200 บาท`,
              size: "xs",
              color: "#6B7280",
              wrap: true,
            },
          ],
        },
        footer: {
          type: "box",
          layout: "vertical",
          spacing: "sm",
          paddingAll: "12px",
          contents: [
            ...reasonButtons,
            {
              type: "button",
              style: "link",
              height: "sm",
              action: {
                type: "postback",
                label: "ยกเลิก",
                data: `action=cancel_prompt&orderId=${order.id}`,
              },
            },
          ],
        },
      },
    },
  ];
}
