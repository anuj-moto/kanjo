# Kanjō M1 contract: shared names, signatures, wording and file ownership

Slack was removed on 2026-12-06 (owner's decision).

Every M1 package builds against this file. If a package needs something that is not here, it asks rather than
inventing a name. Plan: `/Users/anuj/.claude/plans/the-whole-app-seems-cosmic-star.md`. Spec:
`docs/superpowers/specs/2026-12-06-restaurant-platform-design.md` (the plan overrides it where they differ).

## Ground rules (every package)

- Work only in `/Users/anuj/Desktop/kanjo/.claude/worktrees/restaurant-operations` (branch `kanjo`), and only in
  the files your package owns (table at the end). If you must change a file you do not own, stop and say so in your
  report instead.
- No `git commit`, `git stash`, branch switches, pushes or `supabase db push`. Leave your changes uncommitted.
- Do not run the test suites (`npm test`, `npm run test:*`, Playwright, the simulator). Write the tests your package
  owns; they run once at the end of the release. Light checks are allowed and expected:
  - type check: `npx tsc --noEmit -p apps/web/tsconfig.json` (the web app) and/or `npx tsc --noEmit -p packages/core/tsconfig.json`
  - SQL: `KANJO_MIGRATIONS_ONLY=1 bash supabase/tests/run-in-docker.sh` (loads every migration into a throwaway Postgres 16)
- Next.js 16 differs from older versions: read the relevant guide in `node_modules/next/dist/docs/` before writing
  Next.js code. Stay Postgres 16 compatible (production is 17).
- Keep the database wording `the till should` (the app matches it in `apps/web/server/payments.ts`).
- India only: ₹ INR, India Standard Time (Asia/Kolkata, UTC+05:30, no daylight saving), +91 phones, GST.

## Brand

- `packages/core/src/brand.ts` (new, exported from `packages/core/src/index.ts`):
  `PRODUCT_NAME = 'Kanjō'`, `ASSISTANT_NAME = 'Ask Kanjō'`, `ASSISTANT_SHORT = 'Kanjō'`.
- `apps/web/lib/brand.ts` (new): re-exports the three, plus
  `UNREACHABLE = 'Could not reach Kanjō. Check the connection and try again.'` (replaces the 28 copies of
  "Could not reach Kanjō. Check the connection and try again.").
- `apps/web/lib/brand.ts` also has the support line (final fix wave): `SUPPORT_LINE` ("contact Kanjō support", plus
  " at <contact>" when `NEXT_PUBLIC_KI_SUPPORT_CONTACT` is set) and `OWNERS_SUPPORT` ("Owners: contact Kanjō
  support…."), used where an owner has to ask the team that runs Kanjō (paused access, Business details, the owner's
  phone or name). `NEXT_PUBLIC_*` values are written into the build, so a change needs a redeploy.
- Internal identifiers stay: `@kanjo/*` packages, `kanjo_*` cookies, `KANJO_*` env vars, file and folder names.

## Money (`packages/core/src/money.ts`)

Amounts stay integers in minor units (1/100 of a rupee: paise). The type stays `Kobo`; add `export type Paise = Kobo`.

| Name                                   | Behaviour                                                                                                                                                                                                                                                                    |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kobo(n)`                              | unchanged (asserts an integer)                                                                                                                                                                                                                                               |
| `inr(rupees: number): Kobo`            | whole rupees → minor units (replaces the old currency's helper)                                                                                                                                                                                                              |
| `formatRupees(minor: number): string`  | `₹1,23,456`; `₹1,23,456.50` (decimals only when not zero); `₹0`; negative `−₹500` (U+2212). Indian grouping (en-IN)                                                                                                                                                          |
| `parseRupees(input: string): Kobo`     | accepts an optional `₹`, `Rs`, `Rs.` or `INR` prefix (any case, optional space), Indian grouping (`1,23,456.50`), western grouping (`123,456.50`) or none (`123456`); 0 or 2 decimals; refuses `12.5`, negatives and anything else with `Error('Unclear amount: "<input>"')` |
| `compactRupees(minor: number): string` | chart axes: under ₹1,000 `₹950`; under ₹1 lakh `₹12.5K`; under ₹1 crore `₹1.2L`; else `₹3.4Cr` (at most one decimal, trailing `.0` dropped)                                                                                                                                  |
| `moneyParts(minor: number)`            | `{ sign: '' \| '−', symbol: '₹', whole: '1,23,456', fraction: '' \| '50' }` (what `<Money>` renders)                                                                                                                                                                         |
| `plainRupees(minor: number): string`   | Indian grouping without the ₹, for a value put back into a field: `4,80,000`, `45.50`, negative with `-` (final fix wave)                                                                                                                                                    |

The old currency's formatter, parser and amount helper were kept as deprecated aliases during the sweep and are
deleted (A7b).

## Days and limits (`packages/core/src/days.ts`, `policy.ts`)

- `IST_OFFSET_MS = 19_800_000`. `ist(wall: string): Date` reads `YYYY-MM-DDTHH:MM` as India time (replaces the old
  city-named helper, which is deleted).
- `businessDateFor(instant, policy)`, `lockInstant(date, policy)`, `acceptsEntries(...)`, `routeEntry(...)` keep their
  signatures and use IST.
- `Policy`: the old city-named cutoff and lock keys become `cutoffHour` (6) and `lockHour` (11).
- India default limits (`DEFAULT_POLICY` in core, and `default_policy_body()` in SQL, identical):

| Key                      | Value   | Meaning                                         |
| ------------------------ | ------- | ----------------------------------------------- |
| `unitPriceTolerancePct`  | 10      | price rise the GM can clear                     |
| `ownerApprovalPricePct`  | 15      | above this the owner approves                   |
| `orderTotalTolerancePct` | 5       | bill against its order                          |
| `noOrderLimit`           | 2500000 | ₹25,000: biggest bill without an order          |
| `maxBillAgeDays`         | 7       | oldest bill date accepted                       |
| `lineRounding`           | 100     | ₹1                                              |
| `cashTolerance`          | 50000   | ₹500: cash difference that posts without a note |
| `cashGmLimit`            | 200000  | ₹2,000: cash difference the GM can explain      |
| `duplicateWindowMinutes` | 10      | same supplier and amount                        |
| `cutoffHour`             | 6       | business day turns at 06:00 IST                 |
| `lockHour`               | 11      | the previous day locks at 11:00 IST             |

## Phones (`packages/core/src/people.ts`, `countries.ts`)

- `normalizePhone(input, dial = '91')`. `DEFAULT_COUNTRY = 'IN'`; India first in `COUNTRIES` (others kept);
  `countryOf` and `splitPhone` fall back to India.
- Indian mobiles are shown `98765 43210` (5-5).
- One rule for every phone field (final fix wave): `PhoneKind = 'mobile' | 'any'`; `phoneProblem(e164, kind)` returns
  the plain message for an Indian number that is wrong ("An Indian number has 10 digits after +91, like 98765 43210.";
  a `mobile` must start with 6, 7, 8 or 9) or null; `readPhone(typed, dial, kind)` returns `{ ok: true, phone }` or
  `{ ok: false, message }` ("The phone number looks wrong. Check the country code and the number." when it can't be
  read); `prettyPhone(phone, dial = '91')` shows a stored number. People, the console's owner, sign-in and suppliers'
  WhatsApp numbers use `mobile`; the outlet phone (which may be a landline) uses `any`.

## Bill and POS reading (final fix wave)

- **Bills** (`packages/reader/src/bill.ts`): schema `bill@2` adds `tax_lines` (each printed tax line once: label and
  amount) and `round_off` (as printed, sign and all); prompts `bill_read.a@3` and `bill_read.b@3`. The model only copies
  printed fields: `to-core.ts` adds the tax lines when the bill prints no tax total (a printed total wins; one unclear
  line leaves tax unread), and passes the round-off's size. `checkBill` (`CHECKS_VERSION = 'checks-1.3'`) accepts a gap
  between the lines (with tax, discount and freight) and the total of up to `policy.lineRounding` (₹1 on India's
  limits): "Total rounded down by ₹0.40, as the bill prints" when the printed round-off matches, "…, within the ₹1
  allowed" when it doesn't. A printed round-off never widens that allowance.
- **POS reports** (`packages/core/src/pos.ts`, `POS_PARSER_VERSION = 'pos-generic@3'`; VAT lines count as taxes):
  `readGross(figures, policy)` returns `{ reading: 'with_tax' | 'before_tax', gross, roundOff }` or null. Including tax:
  payments = gross − discounts; before tax: payments = gross − discounts + taxes and service; a gap up to
  `policy.lineRounding` is the round-off and goes into sales. `saveReport` stores gross in the including-tax form, with
  `gross_read` and `round_off` in `save_pos_report`'s fields (columns `pos_reports.gross_read` and `round_off_kobo`), so
  the database's close gate and the posting rules are unchanged. `closeGates` accepts either reading.

## Web helpers

- `apps/web/server/dates.ts`: `today()` (business date in IST) and `calendarDate()` (IST calendar date);
  the old city-named versions are deleted.
- `apps/web/components/kanjo/format.ts`: `clock(d)` (`9:30 pm`: `en-IN`, Asia/Kolkata, 12-hour) and `dayOf(d)`
  (`Mon, 7 Dec`: `en-IN`, Asia/Kolkata); the old city-named versions are deleted.
  `longDate(iso)` formats a business date string the same way (`Mon, 7 Dec`, `en-IN`); use it for dates, `dayOf` for
  instants.
- `apps/web/server/policy.ts`: `activePolicy(outletId: string, on?: string)` (the limits in force for that outlet's
  business; `on` defaults to `today()`). Callers in other packages pass the outlet id they already have.
- `apps/web/server/session.ts`: `Viewer` gains `business: { id: string; name: string } | null` and `paused: boolean`
  (the business is suspended); `Outlet` gains `businessId: string` and `salesSource: 'pos_report' | 'tables'`.
  `getViewer` is wrapped in React `cache()`. View-as works only for people with a live membership at an outlet the
  signed-in owner owns. Also exported: `mayViewAs(viewer, personId)` (that rule, for pages that offer view-as), `UUID`
  (a strict uuid pattern) and the types `Business` and `SalesSource`. `apps/web/server/dates.ts` also exports
  `withinDates(m, on?, now?)` / `AccessDates` (a membership within its dates and not yet switched off).
  `activePolicy` throws for an id that is not an outlet.

## Database (M1)

Migration files: `supabase/migrations/20261206000001_businesses.sql`, `20261206000002_business_scoped_functions.sql`,
`20261206000003_people_and_platform.sql`. Database tests: `supabase/tests/23_tenancy.sql`, `24_ist_days.sql`,
`25_money_text.sql`, `26_platform.sql`, `27_people_tenancy.sql`, `28_generic_functions.sql`.

**`public.businesses`**: `id uuid pk default gen_random_uuid()`, `name text not null` (2–80), `legal_name text`,
`gstin text` (nullable; when set matches `^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`), `address text`,
`state text`, `gst_rate_bp int not null default 500` (500 or 1800), `service_charge_bp int not null default 0`
(0–2000), `discount_limit_kobo bigint not null default 100000` (₹1,000), `status text not null default 'active'`
(`active` | `suspended`), `suspended_at timestamptz`, `suspended_reason text`, `slack_enabled boolean not null default
false`, `pos_email_enabled boolean not null default false`, `created_by uuid references people`, `created_at timestamptz
not null default now()`. RLS on; members of any of its outlets read it (not the flags, the reason or `created_by`).

**`outlets`**: `business_id uuid not null references businesses`, `sales_source text not null default 'pos_report'`
(`pos_report` | `tables`; `tables` becomes usable in M2). Outlet name unique per business (`(business_id, lower(name))`),
POS tag unique per business.

**`policies`**: `business_id uuid not null`; key `(business_id, version)`; the `check_runs → policies` foreign key goes
(`record_checks` checks the version exists in the document's business). RLS: members of the business read its
limits only.

**`audit_log`**: gains `business_id uuid` and `outlet_id uuid`, filled by a before-insert trigger from
`detail->>'outlet'`, `detail->>'business'` or the actor's business.

**Accounts**: 1010 "Card clearing" (was "Card clearing" with the old bank's name); 2300 "GST and VAT payable" (a bar's state VAT on alcohol posts with GST); 1300 "GST input credit" (was
"VAT receivable"); 2100 "Other taxes payable" (was "VAT payable"; nothing posts to 1300 or 2100). Core `accounts.ts`
carries the same names.

**Signatures** (all `SECURITY DEFINER` functions that are new or redefined: `revoke execute … from public, anon,
authenticated; grant execute … to service_role;` unless today they are deliberately callable by `authenticated`):

| Function                                                                                                                                         | Notes                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `business_date_for(p_at timestamptz) returns date`                                                                                               | body now Asia/Kolkata, cutoff 6                                                                                                                                                                                                                                                                                                           |
| `lock_instant(p_date date) returns timestamptz`                                                                                                  | next day 11:00 Asia/Kolkata                                                                                                                                                                                                                                                                                                               |
| `money_text(p_minor bigint) returns text`                                                                                                        | exactly `formatRupees`; replaces the old currency's formatter, which is dropped once no function calls it                                                                                                                                                                                                                                 |
| `membership_live(p_outlet uuid, p_from date, p_to date, p_ended timestamptz) returns boolean`                                                    | dates live on today's IST business date AND the outlet's business is `active`; replaces the 3-argument version (dropped)                                                                                                                                                                                                                  |
| `default_policy_body() returns jsonb`                                                                                                            | the India defaults above                                                                                                                                                                                                                                                                                                                  |
| `policy_in_force(p_business uuid, p_on date) returns policies`                                                                                   | signed by an owner and an accountant of that business; replaces `policy_in_force(date)` (dropped)                                                                                                                                                                                                                                         |
| `policy_value(p_outlet uuid, p_key text) returns bigint`                                                                                         | replaces `policy_value(text)` (dropped)                                                                                                                                                                                                                                                                                                   |
| `outlet_business(p_outlet uuid) returns uuid`                                                                                                    | helper                                                                                                                                                                                                                                                                                                                                    |
| `person_business(p_person uuid) returns uuid`                                                                                                    | helper: the business of the person's live memberships                                                                                                                                                                                                                                                                                     |
| `platform_admins` table                                                                                                                          | `person_id uuid pk references people`, `added_by uuid references people`, `added_at timestamptz not null default now()`; RLS on, no policies                                                                                                                                                                                              |
| `is_platform_admin(p_person uuid) returns boolean`, `assert_platform_admin(p_person uuid)`                                                       |                                                                                                                                                                                                                                                                                                                                           |
| `bootstrap_platform_admin(p_name text, p_phone text, p_pin text) returns uuid`                                                                   | refused once any platform admin exists                                                                                                                                                                                                                                                                                                    |
| `pin_attempt(p_phone text, p_pin text) returns jsonb`                                                                                            | shared lookup, lock and compare                                                                                                                                                                                                                                                                                                           |
| `sign_in_with_pin(p_phone text, p_pin text) returns jsonb`                                                                                       | as today plus `business_id`, and reason `suspended`                                                                                                                                                                                                                                                                                       |
| `sign_in_platform(p_phone text, p_pin text) returns jsonb`                                                                                       | `{ok, reason?, until?, person_id, session_version}` for platform admins only; reasons exactly `wrong` (unknown phone or wrong PIN), `locked` (with `until`), `not_admin` (right PIN, not a platform admin)                                                                                                                                |
| `create_business(p_by uuid, p_name text, p_settings jsonb, p_outlet_name text, p_owner_name text, p_owner_phone text, p_pin text) returns jsonb` | `{business_id, outlet_id, owner_id}`; settings keys: `legal_name`, `gstin`, `address`, `state`, `gst_rate_bp`, `service_charge_bp`, `discount_limit_kobo`; owner's PIN is temporary; limits = `default_policy_body()` as policy-1.0, with `proposed_by` null (set up by Kanjō)                                                            |
| `update_business_settings(p_by uuid, p_business uuid, p_settings jsonb)`                                                                         | settings keys above plus `name`; only keys present change; a text key (`legal_name`, `gstin`, `address`, `state`) sent as null or blank is cleared; `name` can't be cleared; a numeric key (`gst_rate_bp`, `service_charge_bp`, `discount_limit_kobo`) sent as null is refused. `create_business`: keys left out take the column defaults |
| `set_business_status(p_by uuid, p_business uuid, p_status text, p_reason text)`                                                                  |                                                                                                                                                                                                                                                                                                                                           |
| `platform_add_outlet(p_by uuid, p_business uuid, p_name text, p_sales_source text default 'pos_report') returns uuid`                            |                                                                                                                                                                                                                                                                                                                                           |
| `platform_set_outlet_setting(p_by uuid, p_outlet uuid, p_key text, p_value text)`                                                                | key `sales_source` (M2 adds more)                                                                                                                                                                                                                                                                                                         |
| `platform_set_pin(p_by uuid, p_person uuid, p_pin text)`                                                                                         | temporary PIN for a locked-out owner                                                                                                                                                                                                                                                                                                      |

`bootstrap_owner` is dropped. Every platform function writes an audit row with `business_id` and
`detail.platform = true`.

## Wording (users must never see the old client)

| Old                                                                      | New                                                                                                 |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| the previous owner's name (mid-sentence)                                 | the owner                                                                                           |
| the previous owner's name (sentence start)                               | The owner                                                                                           |
| the previous owner's name with 's                                        | the owner's                                                                                         |
| his / him (meaning the previous owner)                                   | their / them                                                                                        |
| a label or chip with the previous owner's name                           | `Owner`                                                                                             |
| `With` and the previous owner's name                                     | `With the owner`                                                                                    |
| `Ask` and the previous owner's name                                      | `Ask the owner`                                                                                     |
| Ask Kanjō's instructions addressing the previous owner                   | address the person asking as "you"                                                                  |
| a notice where the owner's real name helps                               | their display name from the data (e.g. `person_name(p_by)`)                                         |
| Ask Kanjō                                                                | `ASSISTANT_NAME` (Ask Kanjō)                                                                        |
| the previous client's restaurant name                                    | the business's or outlet's own name, or drop it                                                     |
| the previous client's bank (slip, settlement, card clearing)             | card (card slip, card settlement, card clearing)                                                    |
| the old currency's name and symbol                                       | rupees, ₹                                                                                           |
| kobo (in anything a user reads)                                          | paise                                                                                               |
| the old city's time                                                      | India time (IST)                                                                                    |
| the previous client's examples (names, suppliers, places, phone numbers) | Indian ones (e.g. Ravi, Priya, "Fresh Farm Vegetables", Bandra, `98765 43210`)                      |
| VAT (on sales)                                                           | GST (a bar's state VAT on alcohol is the exception: it posts with GST, to 2300 GST and VAT payable) |

Comments are reworded in the same pass. Old migrations, the old stress-test report and specs are history and stay as
they are.

## File ownership

| Package                       | Owns                                                                                                                                                                                                                                                                                                             |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1 India building blocks      | `packages/core/src/{money,days,policy,countries,people,brand,index}.ts`, `packages/core/test/{money,days}.test.ts`, `apps/web/lib/{brand,duties}.ts`                                                                                                                                                             |
| A2 Database                   | `supabase/**` (migrations, seed, tests, demo), `apps/web/test/support/world.ts`, `apps/web/test/sim/week.sim.ts`                                                                                                                                                                                                 |
| A3 App foundation             | `apps/web/server/{session,dates,policy,auth,people}.ts`, `apps/web/app/actions.ts`, `apps/web/components/kanjo/{money.tsx,money-input.tsx,phone-field.tsx,format.ts}`                                                                                                                                            |
| A4-S1                         | `apps/web/app/(app)/` folders starting a–m                                                                                                                                                                                                                                                                       |
| A4-S2                         | `apps/web/app/(app)/` folders starting n–z, other files directly in `apps/web/app/(app)/`, and root app files (`apps/web/app/*` except `actions.ts`, `page.tsx`, `login/`, `platform/`, `loading.tsx`, `icon.svg`, `apple-icon.tsx`, `app-icon/`) including `layout.tsx`, `manifest.ts`                          |
| A4-S3                         | `apps/web/server/**` (except A3's files and `server/platform/`), `apps/web/lib/**` (except `brand.ts`, `duties.ts`, `signed-cookie.ts`)                                                                                                                                                                          |
| A4-S4                         | `apps/web/components/**` (except A3's files, `components/kanjo/auth/`, `components/kanjo/brand.tsx`, `components/kanjo/wordmark-paths.ts`), `packages/core/src/**` (except A1's files), `packages/reader/src/**`                                                                                                 |
| A5 Platform console and brand | `apps/web/app/platform/**`, `apps/web/server/platform/**`, `apps/web/lib/signed-cookie.ts`, `apps/web/components/kanjo/auth/**`, `apps/web/components/kanjo/{brand.tsx,wordmark-paths.ts}`, `apps/web/app/{login/**,page.tsx,loading.tsx,icon.svg,apple-icon.tsx,app-icon/**}`, `apps/web/scripts/bootstrap.mjs` |
| A6 Tests                      | `apps/web/test/**` (except `support/world.ts` and `sim/`), `apps/web/e2e/**`, `packages/core/test/**` (except A1's two files), `packages/reader/test/**`                                                                                                                                                         |
| Me (integration)              | this contract, `README.md`, `.github/**`, `package.json` files, and anything unassigned                                                                                                                                                                                                                          |
