-- Kanjō: sample history for reviewing the owner's Insights on a LOCAL database. Never part of the seed, never for the
-- live project. It makes an outlet "Juhu (sample data)" that the seed's owner owns, and seven months of plausible days
-- from 1 April 2026 at a Mumbai restaurant's scale: sales with a weekday/weekend pattern and a slow climb, POS reports
-- with covers, card settlements the next day, cash banked on Mondays, purchases on credit and cash, suppliers paid on
-- Fridays, salaries, rent, generator diesel and the rest. Most of the takings come by UPI, then card, then cash. The 5%
-- GST inside the takings (5/105 of what guests paid, rounded half up) is posted as the books post it since the tax
-- split: CGST to 2310 and SGST to 2320, half each with the odd paisa to CGST, as each POS report prints it. UPI waits in
-- UPI clearing (1015) and settles the next day with the card, less the provider's fee. Every entry goes through post_entry with the clock set to
-- its own day (India time), so the 11:00 lock and the seal hold. The numbers are fixed (no randomness): loading it twice
-- changes nothing.
--
--   npm run demo:insights -w @kanjo/web

do $$
declare
  o constant uuid := 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  owner_id constant uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  first_day constant date := '2026-04-01';
  last_day date := (now() at time zone 'Asia/Kolkata')::date - 1;
  d date; i int := 0; dow int; noise numeric;
  gross bigint; disc bigint; netk bigint; card bigint; cash bigint; xfer bigint; covers int; rep bigint;
  gst bigint; cgst bigint; sgst bigint;
  prev_card bigint := 0; fee bigint; prev_upi bigint := 0;
  cash_on_hand bigint := 3000000;             -- paise
  s uuid; sups uuid[]; owed bigint[] := array[0, 0, 0, 0]; due_friday bigint[] := array[0, 0, 0, 0];
  bill bigint; k int;
  L jsonb;
  b uuid;
begin
  if exists (select 1 from public.outlets where id = o) then raise notice 'The sample outlet is already loaded.'; return; end if;

  -- The sample outlet joins the business the owner already works for (a business of its own if they have none yet).
  b := public.person_business(owner_id);
  if b is null then insert into public.businesses (name, state) values ('Juhu Hospitality (sample data)', 'Maharashtra') returning id into b; end if;
  insert into public.outlets (id, name, business_id, kind, city) values (o, 'Juhu (sample data)', b, 'restaurant', 'Mumbai');
  insert into public.memberships (person_id, outlet_id, role, duties, active_from) values (owner_id, o, 'owner', '{}', '2026-03-01');
  insert into public.suppliers (outlet_id, name, approval, payment_terms_days) values
    (o, 'Fresh Farm Vegetables', 'approved', 7), (o, 'Crawford Market Meats', 'approved', 7), (o, 'Konkan Coast Seafood', 'approved', 7),
    (o, 'City Beverages', 'approved', 14);
  select array_agg(id order by name) into sups from public.suppliers where outlet_id = o;

  d := first_day;
  while d <= last_day loop
    perform set_config('kanjo.test_clock', d::text || ' 21:00+05:30', true);
    dow := extract(isodow from d)::int;                                  -- 1 Monday .. 7 Sunday
    noise := ((abs(hashtext(d::text || 'sales')) % 1000) / 1000.0 - 0.5) * 0.16;

    if d = first_day then
      perform public.post_entry(o, d, 'opening', 'Opening balances', 'demo:opening',
        jsonb_build_array(jsonb_build_object('account', '1000', 'debit', 3000000), jsonb_build_object('account', '1020', 'debit', 80000000),
                          jsonb_build_object('account', '3900', 'credit', 83000000)), 'posting-1.0', owner_id);
    end if;

    -- Yesterday's card sales settle today, less the bank's fee.
    if prev_card > 0 then
      fee := round(prev_card * 0.005);
      perform public.post_entry(o, d, 'settlement', 'Card settlement', 'demo:settle:' || d,
        jsonb_build_array(jsonb_build_object('account', '1020', 'debit', prev_card - fee), jsonb_build_object('account', '6700', 'debit', fee),
                          jsonb_build_object('account', '1010', 'credit', prev_card)), 'posting-1.1', owner_id);
    end if;
    -- Yesterday's UPI arrives today too, less a small fee.
    if prev_upi > 0 then
      fee := round(prev_upi * 0.002);
      perform public.post_entry(o, d, 'settlement', 'UPI settlement', 'demo:settle-upi:' || d,
        jsonb_build_array(jsonb_build_object('account', '1020', 'debit', prev_upi - fee), jsonb_build_object('account', '6700', 'debit', fee),
                          jsonb_build_object('account', '1015', 'credit', prev_upi)), 'posting-1.1', owner_id);
    end if;

    -- The day's sales: busier Friday and Saturday, a little on Sunday, climbing slowly over the months.
    gross := round(13000000 * (case dow when 5 then 1.45 when 6 then 1.55 when 7 then 1.15 when 1 then 0.85 else 1 end)
                   * (1 + 0.0018 * i) * (1 + noise) / 1000) * 1000;
    disc := round(gross * 0.025 / 1000) * 1000;
    netk := gross - disc;
    card := round(netk * 0.35 / 1000) * 1000;
    xfer := round(netk * 0.45 / 1000) * 1000;
    cash := netk - card - xfer;
    covers := round(gross / (85000 * (1 + 0.0006 * i)));
    -- GST is 5/105 of what guests paid (gross less discounts), rounded half up; the POS prints it as CGST and SGST.
    gst := round(netk * 5 / 105.0);
    sgst := gst / 2;
    cgst := gst - sgst;
    perform public.post_entry(o, d, 'sales', 'Sales, ' || d, 'demo:sales:' || d,
      jsonb_build_array(jsonb_build_object('account', '1010', 'debit', card), jsonb_build_object('account', '1000', 'debit', cash),
                        jsonb_build_object('account', '1015', 'debit', xfer), jsonb_build_object('account', '4900', 'debit', disc),
                        jsonb_build_object('account', '4000', 'credit', gross - gst), jsonb_build_object('account', '2310', 'credit', cgst),
                        jsonb_build_object('account', '2320', 'credit', sgst)),
      'posting-1.1', owner_id);
    cash_on_hand := cash_on_hand + cash;
    prev_card := card;
    prev_upi := xfer;
    -- The report as the GM would paste it: the app reads these lines back to exactly the figures stored beside them.
    insert into public.pos_reports (outlet_id, business_date, source, raw_text, parser_version, gross_kobo, discounts_kobo, taxes_kobo,
                                    covers, bills, card_kobo, cash_kobo, transfer_kobo, created_by, gross_read, cgst_kobo, sgst_kobo, vat_kobo, upi_kobo)
      values (o, d, 'paste',
              concat_ws(E'\n', 'JUHU (SAMPLE DATA)', 'Day end report, business date ' || to_char(d, 'DD/MM/YYYY'),
                        'Gross sales ' || public.money_text(gross), 'Discounts ' || public.money_text(disc), 'Net sales ' || public.money_text(netk),
                        'CGST @ 2.5% ' || public.money_text(cgst), 'SGST @ 2.5% ' || public.money_text(sgst),
                        'Covers ' || covers, 'Bills ' || round(covers / 2.6), 'Card ' || public.money_text(card),
                        'UPI ' || public.money_text(xfer), 'Cash ' || public.money_text(cash)),
              'pos-generic@4', gross, disc, gst, covers, round(covers / 2.6), card, cash, xfer, owner_id, 'with_tax', cgst, sgst, 0, xfer) returning id into rep;
    perform set_config('kanjo.writer', 'fn', true);
    -- Settled the next morning (the last day still waits for its settlements).
    insert into public.day_closes (outlet_id, business_date, report_id, banked_kobo, counted_kobo, expected_kobo, counted_by, counted_at, closed_by, closed_at, clean,
                                   settled_at, upi_settled_at)
      values (o, d, rep, 0, cash_on_hand, cash_on_hand, owner_id, (d::text || ' 23:30+05:30')::timestamptz, owner_id, (d::text || ' 23:40+05:30')::timestamptz, true,
              case when d < last_day then ((d + 1)::text || ' 10:00+05:30')::timestamptz end, case when d < last_day then ((d + 1)::text || ' 10:00+05:30')::timestamptz end);
    perform set_config('kanjo.writer', '', true);

    -- Purchases: one credit bill a day from a supplier in turn, about 31% of sales, and a small cash buy most days.
    k := 1 + (i % 4);
    bill := round(netk * (0.27 + 0.04 * k / 4.0) * (1 + noise / 2) / 1000) * 1000;
    perform public.post_entry(o, d, 'purchase', 'Bill ' || d, 'demo:buy:' || d,
      jsonb_build_array(jsonb_build_object('account', '5000', 'debit', bill), jsonb_build_object('account', '2000', 'credit', bill, 'supplier', sups[k])), 'posting-1.0', owner_id);
    owed[k] := owed[k] + bill;
    if dow <> 7 then
      perform public.post_entry(o, d, 'purchase', 'Market run ' || d, 'demo:cashbuy:' || d,
        jsonb_build_array(jsonb_build_object('account', '5000', 'debit', 180000), jsonb_build_object('account', '1000', 'credit', 180000)), 'posting-1.0', owner_id);
      cash_on_hand := cash_on_hand - 180000;
    end if;

    -- Fridays: pay each supplier what they were owed a week ago.
    if dow = 5 then
      for k in 1..4 loop
        if due_friday[k] > 0 then
          perform public.post_entry(o, d, 'payment', 'Payment to supplier ' || d, 'demo:pay:' || d || ':' || k,
            jsonb_build_array(jsonb_build_object('account', '2000', 'debit', due_friday[k], 'supplier', sups[k]), jsonb_build_object('account', '1020', 'credit', due_friday[k])), 'posting-1.0', owner_id);
          owed[k] := owed[k] - due_friday[k];
        end if;
        due_friday[k] := owed[k];
      end loop;
    end if;

    -- Mondays: bank the till, leaving a float.
    if dow = 1 and cash_on_hand > 2500000 then
      perform public.post_entry(o, d, 'banking', 'Cash banked ' || d, 'demo:bank:' || d,
        jsonb_build_array(jsonb_build_object('account', '1020', 'debit', cash_on_hand - 2000000), jsonb_build_object('account', '1000', 'credit', cash_on_hand - 2000000)), 'posting-1.0', owner_id);
      cash_on_hand := 2000000;
    end if;

    -- Running costs.
    L := null;
    if extract(day from d) = 1 then L := jsonb_build_array('6400', 37500000, '1020', 'Rent'); end if;
    if extract(day from d) = 28 then L := jsonb_build_array('6200', 62000000, '1020', 'Salaries and wages'); end if;
    if extract(day from d) = 15 then L := jsonb_build_array('6500', 3000000, '1020', 'Marketing'); end if;
    if L is not null then
      perform public.post_entry(o, d, 'cost', L->>3, 'demo:cost:' || d || ':' || (L->>0),
        jsonb_build_array(jsonb_build_object('account', L->>0, 'debit', (L->>1)::bigint), jsonb_build_object('account', L->>2, 'credit', (L->>1)::bigint)), 'posting-1.0', owner_id);
    end if;
    if dow = 3 then
      perform public.post_entry(o, d, 'cost', 'Generator diesel', 'demo:cost:' || d || ':6100',
        jsonb_build_array(jsonb_build_object('account', '6100', 'debit', 680000), jsonb_build_object('account', '1020', 'credit', 680000)), 'posting-1.0', owner_id);
    end if;
    if dow = 2 then
      perform public.post_entry(o, d, 'cost', 'Deliveries and transport', 'demo:cost:' || d || ':6600',
        jsonb_build_array(jsonb_build_object('account', '6600', 'debit', 150000), jsonb_build_object('account', '1000', 'credit', 150000)), 'posting-1.0', owner_id);
      cash_on_hand := cash_on_hand - 150000;
    end if;
    if i % 21 = 10 then
      perform public.post_entry(o, d, 'cost', 'Repairs', 'demo:cost:' || d || ':6300',
        jsonb_build_array(jsonb_build_object('account', '6300', 'debit', 1500000), jsonb_build_object('account', '1020', 'credit', 1500000)), 'posting-1.0', owner_id);
    end if;
    if i % 9 = 4 then
      perform public.post_entry(o, d, 'cash_count', 'Cash count short', 'demo:short:' || d,
        jsonb_build_array(jsonb_build_object('account', '6900', 'debit', 20000), jsonb_build_object('account', '1000', 'credit', 20000)), 'posting-1.0', owner_id);
      cash_on_hand := cash_on_hand - 20000;
    end if;

    d := d + 1; i := i + 1;
  end loop;
  perform set_config('kanjo.test_clock', '', true);
  raise notice 'Loaded % days of sample history into "Juhu (sample data)". The owner can switch to it from the outlet menu.', i;
end $$;
