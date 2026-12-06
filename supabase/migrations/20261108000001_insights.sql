-- Ki Control: the owner's Insights. The journal summed per day, entry type and account, so growth and cash flow can be
-- charted over weeks and months without fetching every line. A late entry counts on the day it belongs to; a reversed
-- entry and its reversal are both left out, as system_purchases does. Only the owner and the accountant may ask.
--
-- A function rather than a view: it checks the caller's role once, then reads only the days asked for, instead of
-- checking every row against row-level security (which made a few months of history time out).

-- Finding whether an entry was reversed is a lookup on this column; without an index it scans the whole journal each time.
create index journal_entries_reverses on public.journal_entries (reverses_entry_id) where reverses_entry_id is not null;

create or replace function public.ledger_by_day(p_outlet uuid, p_to date, p_from date default null)
returns table (day date, entry_type text, account_code text, debit_kobo bigint, credit_kobo bigint)
language sql stable security definer set search_path = public as $$
  select coalesce(e.linked_business_date, e.business_date) as day, e.entry_type, l.account_code,
         sum(l.debit_kobo)::bigint, sum(l.credit_kobo)::bigint
  from public.journal_entries e
  join public.journal_lines l on l.entry_id = e.id
  where public.has_role(p_outlet, array['owner', 'accountant']::public.app_role[])
    and e.outlet_id = p_outlet
    -- An entry belonging to a day is posted on that day or later, never before it.
    and (p_from is null or e.business_date >= p_from)
    and coalesce(e.linked_business_date, e.business_date) between coalesce(p_from, '-infinity'::date) and p_to
    and e.entry_type <> 'reversal'
    and not exists (select 1 from public.journal_entries r where r.reverses_entry_id = e.id)
  group by 1, 2, 3
  order by 1, 2, 3
$$;

revoke execute on function public.ledger_by_day(uuid, date, date) from public, anon;
grant execute on function public.ledger_by_day(uuid, date, date) to authenticated, service_role;
