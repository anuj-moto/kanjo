-- The POS day-end report can be uploaded as a file (the email's text or CSV, a PDF, or a photo of the printout). The
-- file is kept with the report and fingerprinted; the same file can't stand behind two reports.

alter table public.pos_reports drop constraint pos_reports_source_check;
alter table public.pos_reports add constraint pos_reports_source_check check (source in ('paste', 'typed', 'email', 'upload'));
alter table public.pos_reports
  add column file_path text,
  add column file_mime text,
  add column file_bytes int check (file_bytes > 0),
  add column file_sha256 text check (file_sha256 ~ '^[0-9a-f]{64}$');
create unique index pos_reports_one_file on public.pos_reports (outlet_id, file_sha256) where file_sha256 is not null;

drop function public.save_pos_report(uuid, uuid, date, text, text, text, text, jsonb, jsonb);
create function public.save_pos_report(p_outlet uuid, p_by uuid, p_date date, p_source text, p_raw text, p_sha256 text,
  p_parser text, p_fields jsonb, p_voids jsonb, p_file jsonb default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype; r bigint;
begin
  c := public.close_row(p_outlet, p_date, p_by);
  if c.counted_kobo is not null then raise exception 'the cash is already counted, so the report can''t change now'; end if;
  if p_source not in ('paste', 'typed', 'email', 'upload') then raise exception 'unknown source %', p_source; end if;
  if p_sha256 is not null and exists (select 1 from public.pos_reports where outlet_id = p_outlet and sha256 = p_sha256) then
    raise exception 'this report was already entered';
  end if;
  if p_file is not null and exists (select 1 from public.pos_reports where outlet_id = p_outlet and file_sha256 = p_file->>'sha256') then
    raise exception 'this file was already used for a report';
  end if;
  insert into public.pos_reports (outlet_id, business_date, source, raw_text, sha256, parser_version, gross_kobo, discounts_kobo, taxes_kobo,
    covers, bills, card_kobo, cash_kobo, transfer_kobo, guest_credit_kobo, created_by, file_path, file_mime, file_bytes, file_sha256)
  values (p_outlet, p_date, p_source, p_raw, p_sha256, p_parser, (p_fields->>'gross')::bigint, coalesce((p_fields->>'discounts')::bigint, 0),
    coalesce((p_fields->>'taxes')::bigint, 0), (p_fields->>'covers')::int, (p_fields->>'bills')::int, coalesce((p_fields->>'card')::bigint, 0),
    coalesce((p_fields->>'cash')::bigint, 0), coalesce((p_fields->>'transfer')::bigint, 0), coalesce((p_fields->>'guest_credit')::bigint, 0), p_by,
    p_file->>'path', p_file->>'mime', (p_file->>'bytes')::int, p_file->>'sha256')
  returning id into r;
  insert into public.day_voids (report_id, line_no, item, amount_kobo)
  select r, t.ord, coalesce(nullif(btrim(t.x->>'item'), ''), 'Void'), (t.x->>'amount_kobo')::bigint
  from jsonb_array_elements(coalesce(p_voids, '[]')) with ordinality as t(x, ord);
  update public.day_closes set report_id = r where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  return r;
end $$;
revoke execute on function public.save_pos_report(uuid, uuid, date, text, text, text, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.save_pos_report(uuid, uuid, date, text, text, text, text, jsonb, jsonb, jsonb) to service_role;
