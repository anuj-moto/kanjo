-- Even a database administrator who forces a change past the guards is caught by the nightly seal check.
\set QUIET on
alter table public.journal_lines disable trigger journal_lines_append_only;
update public.journal_lines set debit_kobo = debit_kobo + 100
  where id = (select l.id from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
              where e.idempotency_key = 'cost:diesel:1026' and l.debit_kobo > 0);
alter table public.journal_lines enable trigger journal_lines_append_only;
do $$ declare broken bigint; expected bigint; begin
  select id into expected from public.journal_entries where idempotency_key = 'cost:diesel:1026';
  broken := public.verify_chain('11111111-1111-1111-1111-111111111111');
  assert broken = expected, format('seal check returned %s, expected %s', broken, expected);
  raise notice 'PASS  a forced edit to the diesel entry is caught by the seal check (entry %)', broken;
end $$;
