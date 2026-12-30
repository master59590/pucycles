import { NextResponse } from "next/server";
import {
  buildOrderLineMessages,
  isSupportedLineKind,
  parseLineTargetIds,
  sendLinePushMessage,
  verifyWebhookSecret,
  type LineOrderPayload,
} from "@/lib/line-notify";
import { getSiteUrl } from "@/lib/seo";
import { createAdminClient } from "@/lib/supabase/admin";

type WebhookRecord = {
  id?: string;
  order_id?: string | null;
  kind?: string;
  title?: string;
  body?: string;
};

type SupabaseWebhookPayload = {
  type?: string;
  table?: string;
  record?: WebhookRecord;
};

type DbOrderDetail = {
  id: string;
  user_id: string;
  order_number: string;
  status: string;
  customer_name: string;
  customer_phone: string;
  shipping_country: string;
  shipping_city: string;
  postal_code: string;
  subtotal_thb: number | string;
  shipping_fee_thb: number | string | null;
  total_thb: number | string | null;
  payment_method: "bank_transfer" | "western_union";
  order_items: Array<{
    product_id: string | null;
    product_name_snapshot: string;
    sku_snapshot: string;
    quantity: number;
    unit_price_thb: number | string;
  }> | null;
  payment_proofs:
    | { storage_path: string; status: string }
    | Array<{ storage_path: string; status: string }>
    | null;
};

function extractWebhookSecret(request: Request): string | null {
  const direct = request.headers.get("x-webhook-secret")?.trim();
  if (direct) return direct;
  const auth = request.headers.get("authorization")?.trim();
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  return null;
}

function getKeyPrefix(): string {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  if (!key) return "missing";
  if (key.startsWith("sb_secret_")) return "sb_secret_";
  if (key.startsWith("sb_publishable_")) return "sb_publishable_";
  if (key.startsWith("eyJ")) return "jwt_eyJ";
  return `other(len=${key.length})`;
}

function resolveCancelLabel(actorType: string | null | undefined, fallbackBody?: string): string {
  if (actorType === "customer") return "ลูกค้ากดยกเลิก / ปฏิเสธค่าส่ง";
  if (actorType === "admin") return "แอดมินยกเลิก";
  if (actorType === "system") return "หมดเวลาจองอัตโนมัติ";
  if (fallbackBody?.includes("ลูกค้ายกเลิก")) return "ลูกค้ากดยกเลิก / ปฏิเสธค่าส่ง";
  if (fallbackBody?.includes("แอดมินยกเลิก")) return "แอดมินยกเลิก";
  if (fallbackBody?.includes("หมดเวลาจอง")) return "หมดเวลาจองอัตโนมัติ";
  return "ยกเลิกคำสั่งซื้อ";
}

export async function POST(request: Request) {
  const expectedSecret = process.env.SUPABASE_WEBHOOK_SECRET?.trim();
  if (!expectedSecret) {
    return NextResponse.json({ error: "SUPABASE_WEBHOOK_SECRET is not configured" }, { status: 503 });
  }

  const receivedSecret = extractWebhookSecret(request);
  if (!verifyWebhookSecret(receivedSecret, expectedSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let payload: SupabaseWebhookPayload;
  try {
    payload = (await request.json()) as SupabaseWebhookPayload;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const record = payload.record;
  if (!record || !record.kind || !record.order_id) {
    return NextResponse.json({ ok: true, skipped: true, reason: "missing_record_or_order" });
  }

  if (!isSupportedLineKind(record.kind)) {
    return NextResponse.json({ ok: true, skipped: true, reason: "unsupported_kind", kind: record.kind });
  }

  const kind = record.kind;
  const targetIds = parseLineTargetIds();
  if (!process.env.LINE_CHANNEL_ACCESS_TOKEN?.trim() || targetIds.length === 0) {
    return NextResponse.json({ ok: true, skipped: true, reason: "line_not_configured" });
  }

  const supabase = createAdminClient();
  const notificationId = record.id ?? null;
  let logRowId: string | null = null;
  let logInsertError: string | null = null;

  // Idempotency guard via line_notification_logs
  if (notificationId) {
    const { data: insertedLog, error: logError } = await supabase
      .from("line_notification_logs")
      .insert({
        notification_id: notificationId,
        order_id: record.order_id,
        kind,
        target_id: targetIds.join(","),
        status: "processing",
      })
      .select("id")
      .single();

    if (logError) {
      if (logError.code === "23505") {
        return NextResponse.json({ ok: true, skipped: true, reason: "already_processed" });
      }
      logInsertError = `${logError.code ?? ""}: ${logError.message}`;
      console.error("line_notification_logs insert error:", logInsertError);
    } else if (insertedLog?.id) {
      logRowId = insertedLog.id as string;
    }
  }

  const updateLog = async (status: "sent" | "failed" | "skipped", errorMessage?: string) => {
    if (!logRowId) return;
    await supabase
      .from("line_notification_logs")
      .update({
        status,
        error_message: errorMessage ?? null,
        sent_at: status === "sent" ? new Date().toISOString() : null,
      })
      .eq("id", logRowId);
  };

  try {
    const { data: orderData, error: orderError } = await supabase
      .from("orders")
      .select(
        "id, user_id, order_number, status, customer_name, customer_phone, shipping_country, shipping_city, postal_code, subtotal_thb, shipping_fee_thb, total_thb, payment_method, order_items(product_id, product_name_snapshot, sku_snapshot, quantity, unit_price_thb), payment_proofs(storage_path, status)",
      )
      .eq("id", record.order_id)
      .maybeSingle();

    if (orderError || !orderData) {
      const detail = orderError
        ? `${orderError.code ?? ""}: ${orderError.message}${orderError.details ? ` (${orderError.details})` : ""}`
        : `No row returned for order_id=${record.order_id}`;
      await updateLog("failed", detail);
      return NextResponse.json(
        {
          error: "Order not found",
          detail,
          logInsertError,
          keyPrefix: getKeyPrefix(),
        },
        { status: orderError ? 500 : 404 },
      );
    }

    const row = orderData as unknown as DbOrderDetail;
    const proof = Array.isArray(row.payment_proofs) ? row.payment_proofs[0] ?? null : row.payment_proofs;
    const orderItems = row.order_items ?? [];
    const productIds = Array.from(
      new Set(orderItems.map((item) => item.product_id).filter((id): id is string => Boolean(id))),
    );

    const [profileResult, productsResult, cancelEventResult, signedProofResult] = await Promise.all([
      supabase.from("profiles").select("email").eq("id", row.user_id).maybeSingle(),
      productIds.length > 0
        ? supabase.from("products").select("id, weight_grams").in("id", productIds)
        : Promise.resolve({ data: [] as Array<{ id: string; weight_grams: number | null }> }),
      kind === "cancelled"
        ? supabase
            .from("order_events")
            .select("actor_type")
            .eq("order_id", row.id)
            .eq("status_to", "cancelled")
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      kind === "payment_submitted" && proof?.storage_path
        ? supabase.storage.from("payment-proofs").createSignedUrl(proof.storage_path, 60 * 60 * 24)
        : Promise.resolve({ data: null }),
    ]);

    const weightByProductId = new Map<string, number>();
    for (const product of (productsResult.data ?? []) as Array<{ id: string; weight_grams: number | null }>) {
      weightByProductId.set(product.id, Number(product.weight_grams ?? 0) || 0);
    }

    const items = orderItems.map((item) => ({
      name: item.product_name_snapshot,
      sku: item.sku_snapshot,
      quantity: item.quantity,
      unitPriceThb: Number(item.unit_price_thb),
      weightGrams: item.product_id ? (weightByProductId.get(item.product_id) ?? 0) : 0,
    }));

    const totalWeightGrams = items.reduce((sum, item) => sum + item.weightGrams * item.quantity, 0);

    const lineOrder: LineOrderPayload = {
      id: row.id,
      orderNumber: row.order_number,
      status: row.status,
      customerName: row.customer_name,
      customerEmail: (profileResult.data as { email?: string | null } | null)?.email ?? "",
      customerPhone: row.customer_phone,
      countryCode: row.shipping_country,
      city: row.shipping_city,
      postalCode: row.postal_code,
      subtotalThb: Number(row.subtotal_thb),
      shippingFeeThb: row.shipping_fee_thb === null ? null : Number(row.shipping_fee_thb),
      totalThb: row.total_thb === null ? null : Number(row.total_thb),
      paymentMethod: row.payment_method,
      totalWeightGrams,
      items: items.map(({ name, sku, quantity, unitPriceThb }) => ({ name, sku, quantity, unitPriceThb })),
      proofUrl: (signedProofResult.data as { signedUrl?: string } | null)?.signedUrl ?? null,
      cancelActorLabel:
        kind === "cancelled"
          ? resolveCancelLabel((cancelEventResult.data as { actor_type?: string } | null)?.actor_type, record.body)
          : null,
    };

    const messages = buildOrderLineMessages(kind, lineOrder, getSiteUrl());

    const results = await Promise.allSettled(
      targetIds.map((targetId) => sendLinePushMessage(targetId, messages)),
    );

    const failures = results
      .filter((r): r is PromiseRejectedResult => r.status === "rejected")
      .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)));

    if (failures.length === targetIds.length) {
      await updateLog("failed", failures.join(" | "));
      return NextResponse.json({ error: failures.join(" | ") }, { status: 502 });
    }

    await updateLog("sent", failures.length > 0 ? `Partial failure: ${failures.join(" | ")}` : undefined);
    return NextResponse.json({
      ok: true,
      kind,
      orderNumber: row.order_number,
      sentCount: targetIds.length - failures.length,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    await updateLog("failed", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
