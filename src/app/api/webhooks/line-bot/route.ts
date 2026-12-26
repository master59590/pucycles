import { NextResponse } from "next/server";
import {
  getLineIntegrationStatus,
  parseLineTargetIds,
  sendLineReplyMessage,
  verifyLineSignature,
} from "@/lib/line-notify";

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
};

type LineWebhookBody = {
  events?: LineWebhookEvent[];
};

function getTargetIdFromSource(source?: LineWebhookEvent["source"]): { label: string; id: string } | null {
  if (!source) return null;
  if (source.type === "group" && source.groupId) return { label: "Group ID", id: source.groupId };
  if (source.type === "room" && source.roomId) return { label: "Room ID", id: source.roomId };
  if (source.userId) return { label: "User ID", id: source.userId };
  return null;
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
    // LINE Developers Console webhook verification sends empty events array
    return NextResponse.json({ ok: true });
  }

  for (const event of events) {
    if (!event.replyToken) continue;

    const target = getTargetIdFromSource(event.source);
    if (!target) continue;

    if (event.type === "join") {
      try {
        await sendLineReplyMessage(event.replyToken, [
          {
            type: "text",
            text: [
              "สวัสดีครับ! บอทแจ้งเตือน PUCYCLES เข้ากลุ่มเรียบร้อยแล้ว",
              "",
              `${target.label}: ${target.id}`,
              "",
              "นำค่าด้านบนไปใส่ใน Vercel Env ชื่อ LINE_ADMIN_TARGET_ID ได้เลยครับ (หรือพิมพ์ id เพื่อดูอีกครั้ง)",
            ].join("\n"),
          },
        ]);
      } catch (error) {
        console.error("LINE join reply error:", error);
      }
      continue;
    }

    if (event.type === "message" && event.message?.type === "text") {
      const text = (event.message.text ?? "").trim().toLowerCase();

      if (["id", "/id", "เช็คid", "เช็ค id", "groupid", "userid"].includes(text)) {
        try {
          await sendLineReplyMessage(event.replyToken, [
            {
              type: "text",
              text: [
                `${target.label} ของแชทนี้คือ:`,
                target.id,
                "",
                "คัดลอกไปใส่ใน Vercel Env ชื่อ LINE_ADMIN_TARGET_ID ได้เลยครับ",
              ].join("\n"),
            },
          ]);
        } catch (error) {
          console.error("LINE id reply error:", error);
        }
        continue;
      }

      if (["เช็ค", "status", "/status", "สถานะ"].includes(text)) {
        const status = getLineIntegrationStatus();
        const configuredTargets = parseLineTargetIds();
        const isMatched = configuredTargets.includes(target.id);
        const missing: string[] = [];
        if (!status.channelAccessTokenSet) missing.push("LINE_CHANNEL_ACCESS_TOKEN");
        if (!status.channelSecretSet) missing.push("LINE_CHANNEL_SECRET");
        if (!status.targetIdSet) missing.push("LINE_ADMIN_TARGET_ID");
        if (!status.webhookSecretSet) missing.push("SUPABASE_WEBHOOK_SECRET");
        if (!status.serviceRoleKeySet) missing.push("SUPABASE_SERVICE_ROLE_KEY");

        try {
          await sendLineReplyMessage(event.replyToken, [
            {
              type: "text",
              text: [
                "สถานะการเชื่อมต่อ PUCYCLES LINE Alert",
                `• ${target.label}: ${target.id}`,
                `• แชทนี้รับแจ้งเตือนอยู่หรือไม่: ${isMatched ? "✅ ใช่ (ตรงกับ LINE_ADMIN_TARGET_ID)" : "⚠️ ยังไม่ตรง (ต้องเพิ่ม ID นี้ใน LINE_ADMIN_TARGET_ID)"}`,
                missing.length === 0
                  ? "• Env บนเซิร์ฟเวอร์: ✅ ครบทุกตัวแล้ว"
                  : `• Env ที่ยังขาด: ${missing.join(", ")}`,
              ].join("\n"),
            },
          ]);
        } catch (error) {
          console.error("LINE status reply error:", error);
        }
      }
    }
  }

  return NextResponse.json({ ok: true });
}
