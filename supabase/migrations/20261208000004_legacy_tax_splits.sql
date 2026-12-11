-- Phase 1 (finance back office), part 4: the taxes posted before the split, moved once by a reviewed adjustment.
--
-- Days closed before the split (20261208000001) posted every tax, and a POS outlet's service charge, to 2300. Those days
-- are sealed and stay as they are. What they left in 2300 is moved once per outlet to where it belongs (CGST 2310, SGST
-- 2320, VAT 2330 and the service charge to 4100), by an adjustment: drafted by the server day by day (each day's report
-- re-read by the parser, or its table bills), checked and proposed by the accountant, approved by the owner, posted on
-- the day it is approved. Each day's split is kept here, so the returns for those weeks can still be filed by head.
-- Only what a day's own sales entry put in 2300 can move, at most what 2300 still holds, and each day once.

create table public.legacy_tax_splits (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  business_date date not null,
  sales_entry_id bigint not null references public.journal_entries(id),
  moved_kobo bigint not null check (moved_kobo > 0),     -- what the day's sales entry put in 2300
  cgst_kobo bigint not null check (cgst_kobo >= 0),
  sgst_kobo bigint not null check (sgst_kobo >= 0),
  vat_kobo bigint not null check (vat_kobo >= 0),
  service_kobo bigint not null check (service_kobo >= 0),
  source text not null check (source in ('reread', 'tables', 'typed')),  -- how the day was split
  adjustment_id bigint not null references public.adjustment_requests(id),
  created_by uuid not null references public.people(id),
  created_at timestamptz not null default now(),
  check (cgst_kobo + sgst_kobo + vat_kobo + service_kobo = moved_kobo)
);
create index legacy_tax_splits_outlet on public.legacy_tax_splits (outlet_id, business_date);
create trigger legacy_tax_splits_insert_only before update or delete on public.legacy_tax_splits for each row execute function public.forbid_edit();
alter table public.legacy_tax_splits enable row level security;
create policy legacy_tax_splits_owner_accountant on public.legacy_tax_splits for select to authenticated
  using (public.has_role(outlet_id, array['owner','accountant']::public.app_role[]));

-- p_days: [{ "date": "2026-11-20", "cgst": 0, "sgst": 0, "vat": 0, "service": 0, "source": "reread" }, ...]
-- One adjustment for them all: Dr 2300, Cr 2310 / 2320 / 2330 / 4100. A day already in a proposed or posted correction
-- is refused, so a day can't move twice; a rejected one can be proposed again.
create or replace function public.propose_tax_reclass(p_outlet uuid, p_by uuid, p_days jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare d jsonb; v_date date; e bigint; held bigint; balance bigint; total bigint := 0;
        t_cgst bigint := 0; t_sgst bigint := 0; t_vat bigint := 0; t_service bigint := 0;
        v_cgst bigint; v_sgst bigint; v_vat bigint; v_service bigint; lines jsonb; res jsonb; adj bigint; n int := 0;
begin
  if not public.member_has_role(p_outlet, p_by, array['accountant', 'owner']::public.app_role[]) then
    raise exception 'only the accountant or the owner proposes adjustments';
  end if;
  if jsonb_typeof(p_days) <> 'array' or jsonb_array_length(p_days) = 0 then raise exception 'pick the days to move'; end if;
  if (select count(distinct x->>'date') from jsonb_array_elements(p_days) x) <> jsonb_array_length(p_days) then
    raise exception 'each day once';
  end if;
  for d in select * from jsonb_array_elements(p_days) loop
    v_date := (d->>'date')::date;
    e := null; held := null;
    v_cgst := coalesce((d->>'cgst')::bigint, 0); v_sgst := coalesce((d->>'sgst')::bigint, 0);
    v_vat := coalesce((d->>'vat')::bigint, 0); v_service := coalesce((d->>'service')::bigint, 0);
    if v_cgst < 0 or v_sgst < 0 or v_vat < 0 or v_service < 0 then raise exception 'no part of % can be negative', public.day_label(v_date); end if;
    if coalesce(d->>'source', '') not in ('reread', 'tables', 'typed') then raise exception 'say how % was split', public.day_label(v_date); end if;
    select je.id, coalesce(sum(jl.credit_kobo - jl.debit_kobo) filter (where jl.account_code = '2300'), 0)
      into e, held
    from public.journal_entries je join public.journal_lines jl on jl.entry_id = je.id
    where je.outlet_id = p_outlet and je.idempotency_key = 'sales:' || p_outlet || ':' || v_date
    group by je.id;
    if e is null or held <= 0 then raise exception '% put nothing in the old tax account', public.day_label(v_date); end if;
    if v_cgst + v_sgst + v_vat + v_service <> held then
      raise exception 'the split for % must add up to the % it put in the old tax account', public.day_label(v_date), public.money_text(held);
    end if;
    if exists (select 1 from public.legacy_tax_splits s join public.adjustment_requests a on a.id = s.adjustment_id
               where s.outlet_id = p_outlet and s.business_date = v_date and a.status in ('proposed', 'posted')) then
      raise exception '% is already in a correction', public.day_label(v_date);
    end if;
    total := total + held; t_cgst := t_cgst + v_cgst; t_sgst := t_sgst + v_sgst; t_vat := t_vat + v_vat; t_service := t_service + v_service;
    n := n + 1;
  end loop;
  select coalesce(sum(jl.credit_kobo - jl.debit_kobo), 0) into balance
  from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
  where je.outlet_id = p_outlet and jl.account_code = '2300';
  balance := balance - coalesce((select sum(s.moved_kobo) from public.legacy_tax_splits s join public.adjustment_requests a on a.id = s.adjustment_id
                                 where s.outlet_id = p_outlet and a.status = 'proposed'), 0);
  if total > balance then raise exception 'the old tax account holds only %', public.money_text(balance); end if;
  lines := jsonb_build_array(jsonb_build_object('account', '2300', 'debit', total))
    || case when t_cgst > 0 then jsonb_build_array(jsonb_build_object('account', '2310', 'credit', t_cgst)) else '[]'::jsonb end
    || case when t_sgst > 0 then jsonb_build_array(jsonb_build_object('account', '2320', 'credit', t_sgst)) else '[]'::jsonb end
    || case when t_vat > 0 then jsonb_build_array(jsonb_build_object('account', '2330', 'credit', t_vat)) else '[]'::jsonb end
    || case when t_service > 0 then jsonb_build_array(jsonb_build_object('account', '4100', 'credit', t_service)) else '[]'::jsonb end;
  res := public.propose_adjustment(p_outlet, p_by,
    'Taxes posted before the split, moved to CGST, SGST, VAT and service charge (' || n || case when n = 1 then ' day)' else ' days)' end,
    lines, 'Old tax account split: ' || n || case when n = 1 then ' day' else ' days' end
      || case when t_service > 0 then '; its service charge (' || public.money_text(t_service) || ') counts as income today' else '' end);
  adj := (res->>'adjustment_id')::bigint;
  insert into public.legacy_tax_splits (outlet_id, business_date, sales_entry_id, moved_kobo, cgst_kobo, sgst_kobo, vat_kobo, service_kobo, source, adjustment_id, created_by)
  select p_outlet, (x->>'date')::date,
         (select je.id from public.journal_entries je where je.outlet_id = p_outlet and je.idempotency_key = 'sales:' || p_outlet || ':' || (x->>'date')),
         coalesce((x->>'cgst')::bigint, 0) + coalesce((x->>'sgst')::bigint, 0) + coalesce((x->>'vat')::bigint, 0) + coalesce((x->>'service')::bigint, 0),
         coalesce((x->>'cgst')::bigint, 0), coalesce((x->>'sgst')::bigint, 0), coalesce((x->>'vat')::bigint, 0), coalesce((x->>'service')::bigint, 0),
         x->>'source', adj, p_by
  from jsonb_array_elements(p_days) x;
  return res || jsonb_build_object('days', n, 'moved', total);
end $$;

revoke execute on function public.propose_tax_reclass(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.propose_tax_reclass(uuid, uuid, jsonb) to service_role;
