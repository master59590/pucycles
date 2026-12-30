begin;

-- 1. Allow service-role RPCs to tag actor_type = 'admin' in record_order_event()
create or replace function public.record_order_event()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_actor text := coalesce(
    nullif(pg_catalog.current_setting('app.actor_type', true), ''),
    case when auth.uid() is null then 'system' when public.is_admin() then 'admin' else 'customer' end
  );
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

-- 2. Service-role only RPC: confirm payment via LINE (atomic stock deduction + row lock)
create or replace function public.service_confirm_payment(p_order_id uuid)
returns table (
  order_number text,
  customer_name text,
  total_thb numeric
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_order public.orders%rowtype;
begin
  select * into v_order
  from public.orders
  where id = p_order_id and status = 'payment_submitted'
  for update;

  if not found then
    raise exception 'Order is not waiting for payment review';
  end if;

  perform pg_catalog.set_config('app.stock_reason', 'online_order', true);
  perform pg_catalog.set_config('app.actor_type', 'admin', true);

  update public.products p
  set stock_quantity = p.stock_quantity - oi.quantity,
      reserved_quantity = greatest(0, p.reserved_quantity - oi.quantity),
      updated_at = now()
  from public.order_items oi
  where oi.order_id = p_order_id and oi.product_id = p.id;

  update public.payment_proofs
  set status = 'approved', reviewed_at = now()
  where order_id = p_order_id;

  update public.orders
  set status = 'paid', reservation_expires_at = now(), updated_at = now()
  where id = p_order_id;

  insert into public.order_events(order_id, event_type, title, detail, actor_type)
  values (p_order_id, 'line_action', 'ยืนยันการชำระเงินผ่าน LINE', 'ตัดสต็อกและยืนยันรับเงินแล้ว', 'admin');

  return query select v_order.order_number, v_order.customer_name, coalesce(v_order.total_thb, v_order.subtotal_thb);
end;
$$;

-- 3. Service-role only RPC: reject payment slip via LINE
create or replace function public.service_reject_payment(p_order_id uuid, p_reason text)
returns table (
  order_number text,
  customer_name text
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_order public.orders%rowtype;
  v_reason text := trim(coalesce(p_reason, ''));
begin
  if char_length(v_reason) not between 3 and 500 then
    raise exception 'Rejection reason must be between 3 and 500 characters';
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id and status = 'payment_submitted'
  for update;

  if not found then
    raise exception 'Order is not waiting for payment review';
  end if;

  perform pg_catalog.set_config('app.actor_type', 'admin', true);

  update public.payment_proofs
  set status = 'rejected', rejection_reason = v_reason, reviewed_at = now()
  where order_id = p_order_id;

  update public.orders
  set status = 'waiting_payment', reservation_expires_at = now() + interval '3 days', updated_at = now()
  where id = p_order_id;

  insert into public.order_events(order_id, event_type, title, detail, actor_type)
  values (p_order_id, 'line_action', 'ปฏิเสธสลิปผ่าน LINE', v_reason, 'admin');

  return query select v_order.order_number, v_order.customer_name;
end;
$$;

-- 4. Service-role only RPC: set/update international shipping quote via LINE
create or replace function public.service_set_shipping_quote(p_order_id uuid, p_shipping_fee_thb numeric)
returns table (
  order_number text,
  customer_name text,
  shipping_country text,
  subtotal_thb numeric,
  shipping_fee_thb numeric,
  total_thb numeric,
  was_update boolean
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_order public.orders%rowtype;
  v_was_update boolean;
begin
  if p_shipping_fee_thb is null or p_shipping_fee_thb < 0 or p_shipping_fee_thb > 1000000 then
    raise exception 'Invalid shipping fee';
  end if;

  select o.* into v_order
  from public.orders o
  where o.id = p_order_id
    and o.shipping_country <> 'TH'
    and o.status in ('shipping_quote', 'waiting_payment')
  for update;

  if not found then
    raise exception 'Order is not eligible for a shipping quote';
  end if;

  v_was_update := (v_order.status = 'waiting_payment');
  perform pg_catalog.set_config('app.actor_type', 'admin', true);

  update public.orders o
  set shipping_fee_thb = p_shipping_fee_thb,
      total_thb = v_order.subtotal_thb + p_shipping_fee_thb,
      status = 'waiting_payment',
      shipping_quote_accepted_at = null,
      reservation_expires_at = now() + interval '3 days',
      updated_at = now()
  where o.id = p_order_id;

  insert into public.order_events(order_id, event_type, title, detail, actor_type)
  values (
    p_order_id,
    'shipping_quote_set',
    case when v_was_update then 'แก้ไขค่าจัดส่งต่างประเทศผ่าน LINE' else 'แจ้งค่าจัดส่งต่างประเทศผ่าน LINE' end,
    'THB ' || trim(to_char(p_shipping_fee_thb, 'FM999,999,990.##')),
    'admin'
  );

  return query select
    v_order.order_number,
    v_order.customer_name,
    v_order.shipping_country,
    v_order.subtotal_thb,
    p_shipping_fee_thb,
    v_order.subtotal_thb + p_shipping_fee_thb,
    v_was_update;
end;
$$;

revoke execute on function public.record_order_event() from public, anon, authenticated;
revoke execute on function public.service_confirm_payment(uuid) from public, anon, authenticated;
revoke execute on function public.service_reject_payment(uuid, text) from public, anon, authenticated;
revoke execute on function public.service_set_shipping_quote(uuid, numeric) from public, anon, authenticated;

grant execute on function public.service_confirm_payment(uuid) to service_role;
grant execute on function public.service_reject_payment(uuid, text) to service_role;
grant execute on function public.service_set_shipping_quote(uuid, numeric) to service_role;

notify pgrst, 'reload schema';
commit;
