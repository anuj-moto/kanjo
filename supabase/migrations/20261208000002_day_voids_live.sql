-- Phase 1 (finance back office), part 2: every void of a day in one list, wherever it was made.
--
-- A POS outlet's voids come on its report (day_voids, explained at the close: void_reasons). A floor outlet's voids are
-- made on its tables (line_voids: a reason given when asked, approved or refused by the GM), and until now never reached
-- the close's void check. They are read here, live, for any day: a floor day's bills can't change after its cash
-- count (reopen_bill refuses), so a past day lists the same voids it closed with, and nothing is copied or rewritten.
--   kind 'report': a void on the day's report; reason null until the GM explains it at the close.
--   kind 'floor':  a dish voided on a table, still waiting for the GM (status 'requested') or approved. A refused void
--                  isn't one: the dish stayed on the bill.
--   kind 'cancel': a dish cancelled before it was cooked; listed, never a void (nothing was made or charged).
create or replace function public.day_void_list(p_outlet uuid, p_date date)
returns table (kind text, ref bigint, item text, amount_kobo bigint, reason text, status text, decided_by uuid, at timestamptz)
language sql stable security definer set search_path = public as $$
  select 'report', v.id, v.item, v.amount_kobo, x.reason, case when x.void_id is null then 'unexplained' else 'explained' end, x.given_by, x.given_at
  from public.day_closes c join public.day_voids v on v.report_id = c.report_id left join public.void_reasons x on x.void_id = v.id
  where c.outlet_id = p_outlet and c.business_date = p_date
  union all
  select 'floor', lv.id, l.name, l.price_kobo, lv.reason, lv.status, lv.decided_by, coalesce(lv.decided_at, lv.created_at)
  from public.line_voids lv join public.visits vi on vi.id = lv.visit_id join public.table_order_lines l on l.id = lv.line_id
  where vi.outlet_id = p_outlet and vi.business_date = p_date and lv.status in ('requested', 'approved')
  union all
  select 'cancel', l.id, l.name, l.price_kobo, l.cancel_reason, 'cancelled', null::uuid, l.created_at
  from public.table_order_lines l join public.visits vi on vi.id = l.visit_id
  where vi.outlet_id = p_outlet and vi.business_date = p_date and l.status = 'cancelled'
  order by 1, 8, 2
$$;

revoke execute on function public.day_void_list(uuid, date) from public, anon, authenticated;
grant execute on function public.day_void_list(uuid, date) to service_role;
