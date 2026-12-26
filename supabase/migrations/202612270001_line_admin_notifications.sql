begin;

-- 1. Delivery log table for LINE notifications (ensures idempotency & easy debugging)
create table if not exists public.line_notification_logs (
  id uuid primary key default gen_random_uuid(),
  notification_id uuid unique references public.admin_notifications(id) on delete cascade,
  order_id uuid references public.orders(id) on delete set null,
  kind text not null,
  target_id text not null default '',
  status text not null default 'processing' check (status in ('processing', 'sent', 'failed', 'skipped')),
  error_message text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

create index if not exists line_notification_logs_created_idx
  on public.line_notification_logs(created_at desc);

alter table public.line_notification_logs enable row level security;

drop policy if exists "admins read line notification logs" on public.line_notification_logs;
create policy "admins read line notification logs"
  on public.line_notification_logs
  for select
  to authenticated
  using (public.is_admin());

grant select on public.line_notification_logs to authenticated;

-- 2. Emit admin_notifications when an order is cancelled (in addition to new_order & payment_submitted)
create or replace function public.record_order_event()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_actor text := case when auth.uid() is null then 'system' when public.is_admin() then 'admin' else 'customer' end;
  v_title text;
  v_cancel_detail text;
begin
  if tg_op = 'INSERT' then
    insert into public.order_events(order_id, event_type, title, detail, status_to, actor_type, actor_id)
    values (new.id, 'order_created', 'สร้างคำสั่งซื้อ', new.order_number, new.status, v_actor, auth.uid());
    insert into public.admin_notifications(order_id, kind, title, body)
    values (new.id, 'new_order', 'มีคำสั่งซื้อใหม่', new.order_number || ' · ' || new.customer_name);
  elsif old.status is distinct from new.status then
    v_title := case new.status
      when 'shipping_quote' then 'รอแจ้งค่าจัดส่ง'
      when 'waiting_payment' then 'รอชำระเงิน'
      when 'payment_submitted' then 'ลูกค้าส่งหลักฐานชำระเงิน'
      when 'paid' then 'ยืนยันการชำระเงิน'
      when 'preparing' then 'เริ่มเตรียมสินค้า'
      when 'shipped' then 'จัดส่งสินค้าแล้ว'
      when 'cancelled' then 'ยกเลิกคำสั่งซื้อ'
      when 'refund_pending' then 'เริ่มดำเนินการคืนเงิน'
      when 'refunded' then 'คืนเงินเรียบร้อยแล้ว'
      else 'เปลี่ยนสถานะคำสั่งซื้อ' end;

    insert into public.order_events(order_id, event_type, title, status_from, status_to, actor_type, actor_id)
    values (new.id, 'status_changed', v_title, old.status, new.status, v_actor, auth.uid());

    if new.status in ('shipping_quote', 'payment_submitted') then
      insert into public.admin_notifications(order_id, kind, title, body)
      values (new.id, new.status, v_title, new.order_number || ' · ' || new.customer_name);
    elsif new.status = 'cancelled' then
      v_cancel_detail := case v_actor
        when 'customer' then 'ลูกค้ายกเลิก'
        when 'admin' then 'แอดมินยกเลิก'
        else 'หมดเวลาจองอัตโนมัติ' end;
      insert into public.admin_notifications(order_id, kind, title, body)
      values (new.id, 'cancelled', 'ยกเลิกคำสั่งซื้อ', new.order_number || ' · ' || new.customer_name || ' (' || v_cancel_detail || ')');
    end if;
  end if;
  return new;
end;
$$;

-- 3. Emit admin_notifications when an international customer accepts the shipping quote
create or replace function public.accept_customer_shipping_quote(p_order_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_order_number text;
  v_customer_name text;
begin
  update public.orders
  set shipping_quote_accepted_at = now(), updated_at = now()
  where id = p_order_id
    and user_id = auth.uid()
    and shipping_country <> 'TH'
    and status = 'waiting_payment'
    and shipping_fee_thb is not null
    and shipping_quote_accepted_at is null
    and reservation_expires_at > now()
  returning order_number, customer_name into v_order_number, v_customer_name;

  if not found then raise exception 'Shipping quote is unavailable or expired'; end if;

  insert into public.order_events(order_id, event_type, title, detail, actor_type, actor_id)
  values (p_order_id, 'shipping_quote_accepted', 'ลูกค้ายืนยันค่าจัดส่ง', null, 'customer', auth.uid());

  insert into public.admin_notifications(order_id, kind, title, body)
  values (p_order_id, 'shipping_quote_accepted', 'ลูกค้ายอมรับค่าจัดส่งแล้ว', v_order_number || ' · ' || v_customer_name);
end;
$$;

revoke execute on function public.record_order_event() from public, anon, authenticated;
revoke execute on function public.accept_customer_shipping_quote(uuid) from public, anon;
grant execute on function public.accept_customer_shipping_quote(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
