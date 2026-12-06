-- Amounts people read are written in rupees the Indian way, exactly as the app's formatRupees writes them: ₹, lakh and
-- crore grouping (₹1,23,456), paise only when there are some, and a true minus sign (U+2212) before the ₹ for a
-- negative. Amounts are kept in paise. Nothing here writes; it is rolled back all the same.
\set QUIET on
begin;
create or replace function pg_temp.is(p_label text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception '% -> expected %, got %', p_label, p_want, p_got; end if;
  raise notice 'PASS  %', p_label;
end $$;

select pg_temp.is('nothing is ₹0', public.money_text(0), '₹0');
select pg_temp.is('50 paise', public.money_text(50), '₹0.50');
select pg_temp.is('5 paise keep their leading zero', public.money_text(5), '₹0.05');
select pg_temp.is('one rupee shows no paise', public.money_text(100), '₹1');
select pg_temp.is('a rupee and a half', public.money_text(150), '₹1.50');
select pg_temp.is('a thousand', public.money_text(100000), '₹1,000');
select pg_temp.is('a lakh and more, grouped the Indian way', public.money_text(12345678), '₹1,23,456.78');
select pg_temp.is('a crore', public.money_text(1000000000), '₹1,00,00,000');
select pg_temp.is('past a crore the grouping keeps going in twos', public.money_text(1234567890123), '₹12,34,56,78,901.23');
select pg_temp.is('a negative has the minus before the ₹', public.money_text(-50000), '−₹500');
select pg_temp.is('a negative with paise', public.money_text(-12345678), '−₹1,23,456.78');
select pg_temp.is('the minus is the true minus sign, not a hyphen', to_hex(ascii(public.money_text(-1))), '2212');
select pg_temp.is('no amount, no text', coalesce(public.money_text(null), 'none'), 'none');

rollback;
