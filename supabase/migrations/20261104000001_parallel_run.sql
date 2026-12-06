-- Ki Control, app phase 7: the parallel run. The accountant's old purchases sheet is pasted in each month; each day's
-- credit and cash purchases are compared with the app's books, live; a difference is explained but still breaks the
-- run of clean days. The accountant signs off the parallel run once enough clean days in a row have passed.

create table public.parallel_sheets (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  month date not null check (extract(day from month) = 1),
  csv text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  lines int not null,
  entered_by uuid not null references public.people(id),
  entered_at timestamptz not null default now(),
  unique (outlet_id, sha256)                             -- the same sheet isn't pasted twice
);

-- What the sheet says for each day; the latest pasted sheet wins. The app's side is worked out live in the view.
create table public.parallel_days (
  outlet_id uuid not null references public.outlets(id),
  day date not null,
  sheet_id bigint not null references public.parallel_sheets(id),
  sheet_credit_kobo bigint not null,
  sheet_cash_kobo bigint not null,
  explanation text,
  explained_by uuid references public.people(id),
  explained_at timestamptz,
  primary key (outlet_id, day)
);

create table public.parallel_signoffs (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  clean_days int not null,
  through_day date not null,
  signed_by uuid not null references public.people(id),
  signed_at timestamptz not null default now(),
  note text
);

create trigger parallel_sheets_insert_only before update or delete on public.parallel_sheets for each row execute function public.forbid_edit();
create trigger parallel_signoffs_insert_only before update or delete on public.parallel_signoffs for each row execute function public.forbid_edit();

-- The app's purchases for a day, as the sheet counts them: credit (accounts payable) and cash (the till), by the day each
-- bill belongs to, a late bill counting on its own day.
create or replace function public.system_purchases(p_outlet uuid, p_day date) returns table (credit_kobo bigint, cash_kobo bigint)
language sql stable security definer set search_path = public as $$
  select coalesce(sum(l.credit_kobo) filter (where l.account_code = '2000'), 0)::bigint,
         coalesce(sum(l.credit_kobo) filter (where l.account_code = '1000'), 0)::bigint
  from public.journal_entries e join public.journal_lines l on l.entry_id = e.id
  where e.outlet_id = p_outlet and e.entry_type = 'purchase' and coalesce(e.linked_business_date, e.business_date) = p_day
    and not exists (select 1 from public.journal_entries r where r.reverses_entry_id = e.id)
$$;

create view public.parallel_compare with (security_invoker = true) as
select d.outlet_id, d.day, d.sheet_credit_kobo, d.sheet_cash_kobo, s.credit_kobo as app_credit_kobo, s.cash_kobo as app_cash_kobo,
       d.sheet_credit_kobo = s.credit_kobo and d.sheet_cash_kobo = s.cash_kobo as clean,
       d.explanation, d.explained_at
from public.parallel_days d
cross join lateral public.system_purchases(d.outlet_id, d.day) s
where public.has_role(d.outlet_id, array['owner', 'accountant']::public.app_role[]);

create or replace function public.save_parallel_sheet(p_outlet uuid, p_by uuid, p_month date, p_csv text, p_sha256 text, p_lines int, p_days jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare s bigint; n int;
begin
  perform public.assert_books_keeper(p_outlet, p_by);
  if extract(day from p_month) <> 1 then raise exception 'a month starts on its first day'; end if;
  if jsonb_typeof(p_days) <> 'array' or jsonb_array_length(p_days) = 0 then raise exception 'no day could be read from the sheet'; end if;
  if exists (select 1 from jsonb_array_elements(p_days) x where date_trunc('month', (x->>'day')::date)::date <> p_month) then
    raise exception 'every row must be in the month you picked';
  end if;
  insert into public.parallel_sheets (outlet_id, month, csv, sha256, lines, entered_by) values (p_outlet, p_month, p_csv, p_sha256, p_lines, p_by) returning id into s;
  insert into public.parallel_days (outlet_id, day, sheet_id, sheet_credit_kobo, sheet_cash_kobo)
  select p_outlet, (x->>'day')::date, s, (x->>'credit_kobo')::bigint, (x->>'cash_kobo')::bigint from jsonb_array_elements(p_days) x
  on conflict (outlet_id, day) do update set sheet_id = excluded.sheet_id, sheet_credit_kobo = excluded.sheet_credit_kobo, sheet_cash_kobo = excluded.sheet_cash_kobo;
  get diagnostics n = row_count;
  return n;
exception when unique_violation then
  raise exception 'this exact sheet was already pasted';
end $$;

create or replace function public.explain_parallel_day(p_outlet uuid, p_day date, p_by uuid, p_note text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_books_keeper(p_outlet, p_by);
  if length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'say what caused the difference'; end if;
  update public.parallel_days set explanation = btrim(p_note), explained_by = p_by, explained_at = public.ki_now() where outlet_id = p_outlet and day = p_day;
  if not found then raise exception 'that day isn''t on a pasted sheet'; end if;
end $$;

-- The accountant signs off the parallel run once the latest days in a row match exactly. The owner is told.
create or replace function public.sign_parallel_run(p_outlet uuid, p_by uuid, p_needed int default 30, p_note text default null) returns int
language plpgsql security definer set search_path = public as $$
declare d record; n int := 0; through date;
begin
  if not public.member_has_role(p_outlet, p_by, array['accountant']::public.app_role[]) then raise exception 'the accountant signs off the parallel run'; end if;
  for d in select c.day, c.clean from public.parallel_days p
           cross join lateral (select p.day, (p.sheet_credit_kobo = s.credit_kobo and p.sheet_cash_kobo = s.cash_kobo) as clean
                               from public.system_purchases(p.outlet_id, p.day) s) c
           where p.outlet_id = p_outlet order by c.day desc loop
    exit when not d.clean;
    n := n + 1;
    through := coalesce(through, d.day);
  end loop;
  if n < p_needed then raise exception 'only % clean days in a row; % are needed', n, p_needed; end if;
  insert into public.parallel_signoffs (outlet_id, clean_days, through_day, signed_by, note) values (p_outlet, n, through, p_by, nullif(btrim(coalesce(p_note, '')), ''));
  perform public.notify(p_outlet, '{owner}', null, 'month', 'Parallel run signed off',
    public.person_name(p_by) || ' signed off ' || n || ' clean days in a row, to ' || public.day_label(through) || '. The old sheet can stop.', '/reconcile/parallel', p_by);
  return n;
end $$;

alter table public.parallel_sheets enable row level security;
alter table public.parallel_days enable row level security;
alter table public.parallel_signoffs enable row level security;
create policy parallel_sheets_books on public.parallel_sheets for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
create policy parallel_days_books on public.parallel_days for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
create policy parallel_signoffs_books on public.parallel_signoffs for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));

revoke all on public.parallel_sheets, public.parallel_days, public.parallel_signoffs, public.parallel_compare from anon, authenticated;
grant select on public.parallel_sheets, public.parallel_days, public.parallel_signoffs, public.parallel_compare to authenticated;
grant all on public.parallel_sheets, public.parallel_days, public.parallel_signoffs, public.parallel_compare to service_role;
grant usage on all sequences in schema public to service_role;
-- The view calls system_purchases as the person reading it.
grant execute on function public.system_purchases(uuid, date) to authenticated;

do $$
declare f text;
begin
  foreach f in array array['public.save_parallel_sheet(uuid, uuid, date, text, text, int, jsonb)', 'public.explain_parallel_day(uuid, date, uuid, text)',
                           'public.sign_parallel_run(uuid, uuid, int, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
