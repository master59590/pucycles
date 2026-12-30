begin;

-- 1. Grant table & sequence privileges in public schema to service_role (required for sb_secret_ / server webhooks)
grant usage on schema public to service_role;
grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;

alter default privileges in schema public grant all privileges on tables to service_role;
alter default privileges in schema public grant all privileges on sequences to service_role;

-- 2. Remove any legacy duplicate triggers on public.orders that also insert into admin_notifications or order_events
do $$
declare
  v_trig record;
begin
  for v_trig in
    select t.tgname
    from pg_trigger t
    join pg_proc p on p.oid = t.tgfoid
    where t.tgrelid = 'public.orders'::regclass
      and not t.tgisinternal
      and t.tgname <> 'record_order_event_trigger'
      and (p.prosrc ilike '%admin_notifications%' or p.prosrc ilike '%order_events%')
  loop
    execute format('drop trigger if exists %I on public.orders', v_trig.tgname);
  end loop;
end;
$$;

drop trigger if exists set_order_payment_instructions_trigger on public.orders;

commit;
