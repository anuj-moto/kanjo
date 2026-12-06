# Kanjō

Purchasing, payments, the day's close and the books for restaurant businesses in India: one app for the floor and the money. Rupees (₹), India time (IST), +91 phone numbers and GST throughout. We run it as a platform: a platform admin sets up each business with its first outlet and its owner, the owner runs everything else, and no business ever sees another's.
Design: `docs/superpowers/specs/2026-12-06-restaurant-platform-design.md`.

## What is in here

| Folder | What it is |
|---|---|
| `packages/core` | The ledger engine: money in whole paise (1/100 of a rupee; the type is still called `Kobo`), chart of accounts, posting rules, C-A-P checks, the 06:00 cut-off and 11:00 lock in India time, rupees with Indian grouping (₹1,23,456). Pure TypeScript, no outside services. |
| `supabase/migrations` | The database. It enforces the rules itself: insert-only journal, every entry balances, nobody overpaid, 11:00 lock with a logged, owner-only unlock, a seal on every entry, each role sees only its part, each business sees only its own. |
| `supabase/tests` | Database tests: every rule it must refuse to break, the walkthrough day replayed, who-sees-what, businesses kept apart, the platform console's functions, and the seal check. |
| `apps/web` | Next.js app for Vercel: the restaurant app (`/login`) with its floor screens, the guests' table pages (`/t/<code>`, opened by a table's QR code), the platform console (`/platform`), POS email intake, the daily job and the connection check page. |
| `apps/web/scripts/bootstrap.mjs` | Makes the first platform admin on a fresh live database. |
| `.github/workflows` | The checks, the production guard and the nightly backup (see Branches and releases). |
| `.env.example` | Every setting the app needs, with where to find it. |

## Run the tests

Needs Node 22+, Docker and the Supabase CLI, and Google Chrome for the browser journeys.

```
npm install
npm test                 # unit: the money and ledger engine, the bill reader, reports, the email and job checks
npm run test:db:docker   # database rules, in a throwaway Postgres container (or test:db with Postgres installed)
npm run test:scenarios   # every use case through the app's own server code, on the test stack
npm run test:e2e         # the main journeys in Chrome, on a production build, on the test stack
npm run test:all         # all four, in that order
npm run test:sim         # the simulated week at one outlet, for four seeds one after another (not in test:all)
npm run test:sim:floor   # the simulated week with an outlet that runs its tables, for two seeds (not in test:all)
npm run test:e2e:live    # the table-service journey with Realtime on, then the database-down check (not in test:all)
npm run test:stack:stop  # stops the test stack when you're done
```

**The live run** (`test:e2e:live`, `apps/web/playwright.live.config.ts`) checks that the floor's screens are told by Realtime, so it needs Realtime in the test stack. It is on in `supabase/test-stack/supabase/config.toml`; a test stack that was started without it (before it was switched on) is stopped and started again by the run itself, which then waits for Realtime to answer. To be sure, run `npm run test:stack:stop` first. Never run two browser runs at once: `test:e2e` and `test:e2e:live` use their own ports but share `apps/web/.next`, and the live run stops the test stack's gateway for its database-down check.

**The test stack.** Scenarios and browser journeys run on a separate local Supabase (`supabase/test-stack`, ports 553xx). It shares the real migrations and seed, runs beside the dev stack, and is reset at the start of each run. They never touch the dev database, its outlets, or a hosted project; the harness refuses any other address. Each test file builds an outlet of its own with its own team and suppliers, so files run side by side.

**No real Claude or email.** A fake Claude on localhost answers instead (the SDK follows `ANTHROPIC_BASE_URL`): Ask Kanjō, bill reading, order sorting and cost sorting are tested end to end with no key and no cost. The test secrets in `test/support/stack.ts` are dummies for the test stack only.

**What the scenarios cover** (`apps/web/test/scenarios`, the test names read as the list):
- **Sign-in:** each account type opens its home; a wrong type or PIN learns nothing; five wrong PINs lock the account and tell the owner; a temporary PIN ends old sessions and forces a new one; sign out everywhere; tampered cookies open nothing.
- **Ordering:** chef → GM → owner routing; trim, escalate, reject with a reason; marked sent → the receiver expects it; "didn't come" alerts the GM; who may order; Claude sorting a message, Claude down, Claude off.
- **Receiving:** a matching bill posts and the books, balances and deliveries follow; price rises over 10% (GM) and 15% (the owner); no order over ₹25,000; duplicates; bills over a week old; corrections re-checked; rejected bills; typed bills; Claude's reading pre-fills, a differing total is questioned, an outage still lets the bill through.
- **Payments:** due by terms or a set date; tomorrow / today / overdue reminders for the owner and the GM; part and full payments with the books following; overpaying, paying twice and the GM paying refused; cash payments; advances.
- **Requests and costs, suppliers, closing the day** (clean, short, very short, blocked, uploads, unlocking a locked day, settlement), **books and the accountant** (adjustments, bank and supplier statements, month sign-off), **people and limits** (adding, duties, switching off, view-as can't change anything, two-signature limits), **outlets** (adding with details, who edits, nothing seen across outlets), **Today on a busy day** (each person's waiting counts exactly), **Insights and exports** (figures equal the books; who may export), **Ask Kanjō** (real figures, read-only tools, no phone numbers or PINs sent, only the owner) and **connections** (POS email, the daily check, the connection check).
- **POS reports by email:** a PDF or text report carrying an outlet's POS name lands on that outlet's Close the day for the GM to use; one naming no outlet tells the owner.
- **The floor** (`floor.test.ts`, a night of table service at an outlet that runs its tables): the menu, stations and tables; a table's QR link (`KI_APP_URL` when set) and a replaced code; guests ordering from their phones, with pranks declined and the limits per phone, per table and per connection; the station's Start and Ready; the waiter's own orders, a dish cancelled before Start and one voided after it with the GM's approval; discounts within the limit (the GM) and past it (only the owner; the waiter may withdraw one); payment split across UPI, cash and card with tips; the GST invoice, a reopened bill and invoice numbers with no gap; the count and the close (a cash difference for the owner, a day with no sales); the console's switch of sales source; and nobody opening the floor at an outlet on the POS report.

**The browser journeys** (`apps/web/e2e`, on a phone-sized Chrome, navigation also at desktop size): sign-in with a PIN for each account type; each role's grouped navigation and forbidden screens; the chef's message → GM approval → sent → the receiver expects it; a photographed bill read by Claude → a price rise cleared by the GM → the payments-due sheet → the owner pays; the GM closes the day; the owner adds a person with a temporary PIN, and views the app as the GM; Ask Kanjō; the Excel and PDF exports; a table's night on three phones at once (the guest's page from the table's QR code, the waiter's Floor and the cook's Station) until the bill is paid in two parts with a tip, and the floor's back office (Menu, Tables and the QR sheet, Table bills). The live run repeats the table's night with Realtime on, then checks what a guest sees while the database can't be reached. Any console error or sideways scroll fails a journey. A failed journey leaves a screenshot and a trace in `apps/web/test-results`.

## Run the app locally, on seeded data

Needs Docker and the Supabase CLI (`brew install supabase/tap/supabase`). No Claude or hosted Supabase account.

```
supabase start -x gotrue,imgproxy,mailpit,edge-runtime,logflare,vector,supavisor
cp .env.example apps/web/.env.local   # then fill the "Local development" block, see .env.example
npm run dev -w @ki/web                # http://localhost:3000
```

Realtime stays in the stack: the floor's screens (Floor, Station, the guest's page) are told of each change through it (`KI_LIVE` is on by default). For a lighter stack, add `realtime` to the `-x` list and set `KI_LIVE=off` and a short `KI_LIVE_POLL_MS` (say `2000`) in `apps/web/.env.local`; the floor's screens then refresh on that timer instead (`.env.example`'s local block has both lines).

`supabase start` applies the migrations and `supabase/seed.sql`: two businesses (Saffron & Salt Hospitality, with outlets in Bandra, Koregaon Park and Lower Parel, and Tapri Corner Café in Indiranagar), their people and suppliers, Lower Parel's floor (it runs its own tables: a menu, the Kitchen and Bar stations, tables 1 to 8, a waiter and a cook), one platform admin, and the walkthrough day's 10 entries. `supabase db reset` puts it back to that state. Studio is at http://127.0.0.1:54323. Ki Control's local stacks use the same ports as Kanjō's (543xx and 553xx), so only one product's stacks can run at a time: `supabase stop` in one before `supabase start` in the other.

Sign in at `/login` from the list as the owner, the accountant, the GM, the receiver, the head chef, the former receiver, Lower Parel's waiter or cook, or the second business's owner. Every screen reads the database as that person, so row-level security decides what they see. That list is for local development only: it switches itself off unless `KI_DEV_LOGIN=1` and the database is local. The platform admin isn't on it: they sign in to the console at `/platform/login`, with the phone number and PIN listed in `supabase/seed.sql`.

| Screen | Who | What |
|---|---|---|
| Home | Staff | Quick actions (receive, type a bill in, order, ask for something), today's deliveries, my bills, my orders, my requests |
| Today | GM, Owner | **Supplier payments due** are the one thing that rises by itself: on a bill's due date and the day before, a sheet opens when Today does (once per session for a given set; the owner gets "Pay now", the GM "See payments"), with no other way in (`components/ki/payments-due-sheet.tsx`). **At a glance** then holds everything else: a Payments due card (bills due tomorrow or today, and any already late, until paid), **Needs you** (the day's decisions, most pressing first: a delivery that didn't come, yesterday unclosed, then bills, orders, requests, costs, adjustments, new suppliers, differences; three at a time, "See N more" for the rest), and tiles for deliveries, the close, last night and, for the owner, this week. **The books**: the day's figures and transactions, any day. Today and the menu badges read the same `server/waiting.ts`. The owner can unlock a locked day with a written reason (it relocks at the next 11:00). The day's numbers (provisional), the lock, bills, orders and requests waiting, deliveries, the day's transactions with who posted each; the owner also sees their dues, costs and the seal |
| Close the day | GM, Owner (the accountant reads) | The day's checklist: POS day-end report (uploaded as the email's text or CSV, a PDF, or a photo of the printout; or pasted, or typed. Text, CSV and PDF are read by code, a photo is kept as proof while the GM types the figures; the file is stored privately and fingerprinted, and the same file can't back two reports), the card slip equal to the POS card total to the rupee, a reason for every void, cash banked, a blind cash count (the expected figure appears only after; within ₹500 fine, up to ₹2,000 the GM explains, above that the owner approves), deliveries accounted for, no bill waiting, the staff's entries confirmed in one step. Close posts sales and their GST, banking and any cash difference together and seals the day; the database re-checks every gate. At an outlet that runs its own tables there is no POS report: once every table is paid, the day's report is built from its bills (a day with no bills builds a report of zeros and closes with no sales entry), and the tips owed to the team are paid out from their own step |
| Reconcile | Owner, accountant | Overview: card settlements for closed days (the day becomes final), payables control, seal and balance. Bank: the weekly balance against the books, statement lines pasted as CSV, each outgoing line matched to a supplier payment (which clears it) or explained. Statements: each supplier's statement against its ledger; a difference waits to be explained. Parallel run: paste the old purchases sheet for a month; each day's credit and cash purchases are compared with the books, live, to the rupee (an explained difference is kept but restarts the count); "Replay" runs the sheet through the posting rules without saving, to prove they land on its totals and list rows whose supplier isn't known; the accountant signs off after 30 clean days in a row. Month: the checks before signing, the accountant signs (freezing the purchases sheet with a fingerprint), then the owner; after both, the journal refuses entries dated in that month. The sheet downloads as CSV in the old layout (DAY, DESCRIPTION, AMOUNT, REMARKS; credit, cash, then the totals), with the owner's own approvals and the month's adjustments listed |
| Costs | Owner, accountant, GM (own) | Costs typed as one line ("diesel 5520 bank"): code reads the amount and how it was paid and proposes the kind from the words (Claude suggests one when reading is on). The owner's post at once, marked as their own; the GM's and the accountant's wait for the owner. Staff never see costs |
| Adjustments | Accountant, Owner | Correcting entries with a reason: the accountant proposes, the owner approves; the owner's own post at once, marked. The journal is never edited |
| Record | Staff, GM, Owner, accountant | Purchase bill, Request, Expense (a cost) and Sales report (the close). Type a bill in from the paper when there is no photo (it always waits for the GM, or the owner if the GM typed it; photos can be added later from My bills), or ask for something: food, operational, a repair |
| Requests | Everyone | Requests go to the GM, who approves, rejects or sends them on to the owner; the GM's go to the owner. Whoever asked is told, and marks them done |
| Payments | Owner (pays), GM and accountant (view) | Credit bills owed, soonest due first. Due dates come from the supplier's terms or are set by the owner or the GM; the owner is reminded from the day before until paid. They pay with the bank reference and, if they have one, the transfer screenshot; it posts at once. Advances (only the owner, behind an explicit switch) sit on supplier advances until the owner sets them against a bill |
| Notifications | Everyone | The bell: orders approved or changed, sent to the owner, confirmed with the supplier, deliveries that didn't come, bills waiting or cleared, requests, suppliers, payments, and the owner's dues |
| Order | Head chef (ordering duty), GM, Owner | Tomorrow's needs per supplier, typed as a message (Claude sorts it when reading is on) or item by item; priced by code from the last approved prices. The chef's orders go to the GM; the GM's go to the owner; the owner's stand at once, marked self-approved |
| Orders | GM, Owner, accountant | The GM approves, trims or rejects the chef's orders, or sends one on to the owner; repeat daily (standing orders); a WhatsApp message straight to the supplier's chat, then "sent to the supplier" with the day they confirmed (receivers and the owner are told); the day's deliveries, with "didn't come" alerts |
| Receive | Receivers, GM, Owner | "Expected today" first: pick the delivery's order (its supplier is set and the bill is checked against its total, within 5%) or mark it as didn't come, which alerts the GM. Then bill and goods photos (kept, fingerprinted), the total typed from the paper, and Claude's reading fills the rest; the C-A-P checks in `packages/core` decide |
| Exceptions / Approvals | GM / Owner | Bills a check stopped, with photo, readings and reasons: mark correct, fix and re-check, send to the owner, approve, reject. Nobody clears their own bill; the owner's own are marked self-approved |
| My bills | Receivers | Every bill handed in: posted, with the GM, with the owner, not posted |
| Entries | GM, Owner, accountant | The journal as the database lets each role see it |
| Suppliers | Owner, accountant, GM | The supplier list with contact, WhatsApp number and payment terms. The owner's new suppliers are live at once; the GM's wait for the owner. The names each supplier prints on its bills (so readings match it), and the owner's switch to stop buying from one. The owner and the accountant also see what is owed to each |
| Books | Owner, accountant | Trial balance and ledgers |
| People | Owner | User accounts: create one (name, phone number, role, duties, and an optional email; they sign in with the phone number and a PIN the owner sets); open any account to edit its details, change the role or add a place at another outlet (the old role ends at once), switch it off or on (access ends that minute; entries keep their name), sign it out on every device, see the app as them, and read their last 30 days of activity |
| Activity | Owner | What everyone in the business did in the app, newest first, from the records themselves: bills, orders, approvals, deliveries, requests, costs, payments, closes, account changes and sign-ins. Filter by person and by today, 7 or 30 days |
| Limits | Owner, accountant | The limits every check uses (price rises, order tolerance, unordered limit, bill age, cash differences), versioned, for the whole business. A new business starts on the India defaults (₹25,000 without an order; cash differences of ₹500 and ₹2,000). A new version applies from its start day only once the owner and the accountant have both signed; each check records the version that judged it |
| View as | Owner | The screens of anyone at an outlet they own, read only |
| Floor | Waiters (staff with the service duty), GM, Owner | Service, live. New orders guests send from the table's QR code wait here: the waiter checks them with the table, then accepts one with the number of guests (it goes to the stations) or declines it with a reason the guest sees. Then food ready (served with one tap), tables asking for the bill, and every table's state. A table opens to its bill: the waiter takes an order there, cancels a dish before the station starts it or asks for a void after (the GM or the owner approves; once served, a dish can only be discounted), asks for a discount (the GM approves within the business's limit; past it, counting what the bill already has, only the owner approves, though the GM may refuse; the waiter may withdraw one still waiting), shows the bill and takes it in parts (cash with change, UPI, card, a tip). The GM and the owner find voids and discounts to approve here and on the bell, and can reopen a paid bill with a reason; it is paid again under the same invoice number. A card that has just arrived keeps its buttons disabled for a moment, so a tap meant for the card above doesn't land on it |
| Station | Cooks (staff with the kitchen duty), GM, Owner | The kitchen's and the bar's screen, for a tablet on the wall: each station sees only its own tickets, whole, with Start and then Ready; the guest and the waiter see each step. The station chosen stays in the address, so a tablet can be left on its own |
| Menu | GM, Owner | The stations, the categories and the dishes (name, price, preparation time, the station that makes it, veg, non-veg or egg, a photo; a drink with no preparation goes straight to the waiter), sold out and switched off (gone from the guests' menu at once), and the guest page: its colour and logo, ordering from the table on or off, and the invoice code its bills are numbered with. A dish's name, price and time are copied onto each order, so a change applies to new orders only |
| Tables | GM, Owner | The tables, each with its QR code, which opens the menu on a guest's phone at `<KI_APP_URL>/t/<code>`; a printable sheet with a code per table. Replacing a table's code stops the printed one at once; a table can be switched off and on again |
| Table bills | GM, Owner, accountant (reads) | Every bill paid at the tables, by day, with its GST; each opens as its GST invoice (the business's legal name and GSTIN, SAC 996331, the taxable value, CGST and SGST) |

Bill reading: set `ANTHROPIC_API_KEY` in `apps/web/.env.local` and restart. Without it the camera still works and photos are kept; people type the fields. Photos are stored in Supabase Storage (bucket `evidence`, private) and shown only through `/evidence/<id>`, which asks the database first.

Order sorting uses `CLAUDE_TEXT_MODEL` with the same key; without it the chef adds items by hand.

The POS report parser (`packages/core/src/pos.ts`, `pos-generic@3`) reads any "label  figure" layout, CGST, SGST, VAT and service charge lines included, until a real day-end report pins the format; the GM checks every figure before saving.

**What Kanjō expects of a POS day-end report:** gross sales, discounts, taxes and service charge, and the takings by how guests paid (card, cash, UPI or bank transfer, guest credit). Reports print gross in one of two ways, and Kanjō reads either (`readGross` in `pos.ts`):
- **Including tax:** the payments equal gross less discounts.
- **Before tax:** the payments equal gross less discounts plus taxes and service charge.
- **Round-off:** a gap of up to the rounding allowance in the limits in force (₹1 on India's starting limits) is the report's round-off. Guests paid it, so it goes into sales.

On saving, gross is kept in the including-tax form, with how it was read (`gross_read`) and the round-off (`round_off_kobo`), and Close the day shows both. A report whose payments fit neither reading can't close the day until its figures are put right. A bar's state VAT on alcohol posts with GST, to GST and VAT payable (2300).

A bill received without picking an order is checked as an unordered buy (over ₹25,000 goes to the owner). The connection check page is at `/check` until go-live, which removes it (Go live, step 9).

## Signing in

Restaurant teams sign in at `/login` by picking their account type (Owner, Manager, Accountant or Staff), then their phone number (India, +91, unless another country is picked) and a 6-digit PIN.
- The account type is checked only after the PIN is right, so it never helps a stranger learn anything about a number. It must match a role the person holds today, or they're told plainly and not signed in. The pick never grants access by itself.
- A matching type opens that type's home screen (Owner and Manager: Today; Accountant: Ledgers; Staff: Home), at an outlet where they hold that role. The phone remembers the type with the number (`lib/account-types.ts`, `server/auth.ts`).
- PINs are stored only as bcrypt hashes.
- Five wrong PINs lock the account for 15 minutes, and the owner is told.
- The owner adds people under People, gives each a phone number and sets a temporary PIN on their account. They choose their own PIN at first sign-in.
- The owner's own first PIN comes from the platform console, shown once to the platform admin who passes it on; so does a new one if they are locked out.
- Anyone can change their PIN under My account.
- Setting a new PIN, or "Sign out on every device", ends that person's open sessions.
- While the platform has a business suspended, a right PIN from any of its people says only that its access is paused.

Locally, the developer sign-in list still appears under the form, while `KI_DEV_LOGIN=1` and the database is local. The local phones and PINs are listed in `supabase/seed.sql`.

Sign-in has two steps on the device: the number, then the PIN. The page asks the server only once the PIN is complete, so it never reveals whether a number has an account. The phone remembers the last number, so returning staff type only their PIN. "Not you?" forgets it.

## The platform console

We run every business from the console at `/platform` (`apps/web/app/platform`, `apps/web/server/platform`). Only platform admins can open it. They hold no place at any outlet, so they never see a business's books, and the restaurant app won't sign them in.
- **The first platform admin** is made once, by `npm run bootstrap -w @ki/web` on a fresh live database (see Go live). The database refuses a second run; another admin is added in the database.
- **Signing in.** Phone number and PIN at `/platform/login`, with no account type. The console and the restaurant app share one wrong-PIN count: five wrong in a row lock the account for 15 minutes.
- **A new business** (Businesses → New business): its name and legal name, GSTIN, state, GST rate (5% or 18%), service charge and discount limit; its first outlet; and its owner's name and phone number. The owner's temporary PIN is shown once, on that screen only, for the admin to pass on. The owner signs in at `/login` with it, chooses their own, and adds everyone and everything else.
- **Running a business.** On its page: its settings, more outlets and where each outlet's sales come from, suspending it with a reason (its people can't sign in or open anything until it's reactivated; nothing is deleted) and reactivating it, and a new temporary PIN for a locked-out owner, shown once.
- **Switching an outlet to its own tables.** A new outlet takes its sales from another POS's day-end report. On the business's page, under the outlet, choose its own tables and confirm (`platform_set_outlet_setting`, key `sales_source`). Its people then see the floor's screens (Floor, Station, Menu, Tables, Table bills), its floor settings and two stations (Kitchen and Bar) are made, and its sales come from its own table bills. The owner or the GM then adds the menu and the tables and prints the QR codes, and the owner gives the waiters the service duty and the cooks the kitchen duty on People. Switching back to another POS works the same way. Either switch is refused while the outlet has a day that isn't closed (one with a sales report, a cash count or paid bills; the message names the earliest), and the switch back also while any table is open: close the day, or take the table's payment, then switch.
- **Logged.** Every change the console makes is written to the audit log as the platform's, against the business, and listed on the business's page.

### Fixes the console can't make

The console can't change an owner's phone number or reset a platform admin's PIN; both are done in the database. Use Supabase → SQL Editor on Kanjō's live project, in a new query, and delete the query afterwards.

**An owner's phone number** (mistyped at set-up, or a sole owner's new number). Find the owner by the business's name:

```sql
select p.id, p.display_name, p.phone
from public.people p
join public.memberships m on m.person_id = p.id and m.role = 'owner' and m.ended_at is null
join public.outlets o on o.id = m.outlet_id
join public.businesses b on b.id = o.business_id
where b.name = 'Tapri Corner Café';
```

Then set the right number (`+91` and the 10 digits, no spaces). This also signs them out everywhere, and the change is logged:

```sql
with fixed as (
  update public.people set phone = '+919876543210', session_version = session_version + 1, updated_at = now()
  where id = '<their id>' returning id
)
insert into public.audit_log (actor, action, business_id, detail)
select null, 'platform_fix_phone', public.person_home_business(id), jsonb_build_object('platform', true, 'person', id, 'how', 'sql')
from fixed;
```

`INSERT 0 1` means it's done. They sign in with the new number and their PIN; if they've forgotten it, give them a new temporary PIN from the console.

**A platform admin's PIN** (forgotten, or locked). Pick a new 6-digit PIN that isn't easy to guess and put it in both places:

```sql
with reset as (
  update public.people
  set pin_hash = extensions.crypt('<new PIN>', extensions.gen_salt('bf', 10)), pin_set_at = now(), pin_temporary = false,
      failed_pins = 0, locked_until = null, session_version = session_version + 1, updated_at = now()
  where phone = '+919876543210' and public.is_platform_admin(id) and public.pin_ok('<new PIN>')
  returning id
)
insert into public.audit_log (actor, action, detail)
select null, 'platform_reset_admin_pin', jsonb_build_object('platform', true, 'person', id, 'how', 'sql') from reset;
```

`INSERT 0 1` means it's done and the lock is cleared. `INSERT 0 0` means the number isn't a platform admin's, or the PIN is too easy to guess. The console has no way to change a PIN, so this one stays until the next reset: pass it on in person.

## How the app looks

The look is neutral with one green. A soft grey page, white cards, ink text and grey lines carry the app; dark mode is a neutral charcoal. Green is kept for what it means: the main button on a screen, links, what's selected (the current tab, choice or outlet), the focus ring and the macron in the Kanjō wordmark. Size and weight, not colour, make a screen's lead figure stand out. Green, amber and red still mean posted, waiting and stopped, and nothing else. The typeface is Geist; Inter, right behind it, draws the ₹, which Geist lacks.

- **The Kanjō wordmark.** "Kanjō" is set in Fraunces, a soft serif, in ink, with the macron of the ō in leaf green, drawn on its own. `components/ki/brand.tsx` has `Wordmark` and `Lockup` (the wordmark sized for where it sits). **The mark** is a lowercase k from Fraunces under that green bar, white on a dark tile (`KiMark`); it is stored as SVG paths in `components/ki/wordmark-paths.ts`, so the app icon and the PDFs draw the same picture without loading a font.
- **First open.** On a new phone, sign-in starts with three short slides on what Kanjō does (`components/ki/auth/welcome.tsx`). A `ki_welcomed` cookie remembers that they were seen, so returning staff go straight to sign-in.
- **Navigation.** On a phone the tabs float above the bottom edge on frosted glass: a milky layer with a fine grain over an 8px blur, so the page behind shows through softened (the `glass` utility in `globals.css`). Waiting items show as a red dot on the tab or the bell; the count is read out to screen readers. On a wide screen the sidebar folds to a rail of even 40px circles. Whatever is selected (the current tab, choice or outlet) is the primary green with white on it (`--selected`). Quiet surfaces such as icon circles and avatars use `--mint`, a soft neutral grey. On a wide screen the sidebar is a white panel; only the current screen picks up a pale green, with green text.
- **Screens by what they're for.** The sidebar, the phone's More sheet and the Ctrl K menu put screens in groups: **Day to day** (Today, Approvals, Orders, Receive, Close the day, Record, Requests), **Floor** (Floor, Station, Menu, Tables, Table bills; only at an outlet that runs its own tables), **Money** (Payments, Costs, Suppliers), **Books and reports** (Insights, Books, Reconcile, Entries, Adjustments) and **Team and settings** (People, Activity, Limits, Outlet details). Each role sees only the groups it has screens in. The groups come in the order that role uses them, so the accountant's start with Books and reports. When the sidebar is folded to icons, a short rule marks where each group starts (`navFor` in `components/ki/shell/nav.ts`).
- **Outlets and search.** The owner and the accountant switch outlet from a dropdown with a search box. The owner, as themselves, also finds **Add an outlet** at its foot (it opens for them even with one outlet; a name typed in the search that isn't an outlet yet is offered as the new one). They name it, become its owner, and are moved to it to add its team from People and its suppliers from Suppliers. The database (`add_outlet`) refuses anyone else and a name already in use in the business, and writes it to the audit log; the platform console can add outlets too. Each outlet has its own details: what kind of place it is (restaurant, bar, lounge or café), its address, area and city, phone, email, opening hours, seats and FSSAI licence number. The owner fills them in when adding the outlet, or later on **Outlet details** (`/outlet`, also linked from the dropdown, which shows each outlet's area under its name); the address opens in Maps. The GM and the accountant see them read-only. The database (`set_outlet_details`) lets only the owner change them, checks every field and refuses a new outlet whose details are wrong. Suppliers has a search that also matches the names suppliers use on their bills.
- **Loading.** While a screen loads for the first time, the start screen shows the wordmark on the page, the green macron of its ō dropping into place (`app/loading.tsx`). Moving between screens shows a thin green bar at the top (`components/ki/shell/nav-progress.tsx`), and each screen fades in (`app/(app)/template.tsx`). All motion is off when the phone asks for reduced motion.
- **Empty screens and success.** An empty screen shows one icon that fits the moment, in ink, in a soft neutral circle (`components/ki/spot-icon.tsx`): `EmptyState` for a whole screen, `EmptyNote` for one section. Posting a bill or paying a supplier ends on a confirmation with a tick that draws itself (`components/ki/success-mark.tsx`).
- **Light and dark.** The app follows the phone's setting. Anyone can pick Light, Dark or Automatic under My account; the choice is kept on that device.
- **Installable.** Added to a phone's home screen, Kanjō opens full screen with its own icon (`app/manifest.ts`, `app/icon.svg`, `app/apple-icon.tsx`).
- **Tokens.** Every colour, radius and shadow is a token in `apps/web/app/globals.css`, with one block for light and one for dark. Screens use the tokens, never raw colours.
- **Components.** The interface is built from shadcn/ui, in `apps/web/components/ui`. The app's own building blocks are in `apps/web/components/ki`:
  - `PageHeader`, `Section`, `ListCard`/`Row`, `EmptyState`, `EmptyNote`, `SpotIcon`, `StatusBadge`, `Money`, `HeroCard`/`ForestBand`;
  - `ResponsiveDialog`: a sheet on a phone, a dialog on a wide screen;
  - `Combobox`: a searchable list;
  - `Notice`, `MoneyInput`, `NavTabs`, `ConfirmButton`, `Choice`.
- **Adding a component.** Add a shadcn component with `npx shadcn@4.22.1 add <name>`, from `apps/web`, and never with `--overwrite`: button, drawer, input, badge, toggle and sonner are tuned for 44px touch targets. Class names merge through the `cn` package.

## Insights and exports (the owner)

**Insights** (`/insights`, the owner only) charts how the business is doing over 4 weeks, 3 months, 12 months, this year, or any two dates. Each range is compared with the period before it.
- **Growth:** net sales, profit, where the money goes, and covers with spend per cover.
- **Cash flow:** money in against money out, the cash and bank balance, and what falls due to suppliers in the next 14 days.
- Every chart switches to a table. A week or month still running is drawn lighter. Today shows a "This week so far" card.

**What the figures mean** (defined once in `packages/core/src/insights.ts`, so the screen and the exports always agree):
- **Net sales** is after discounts and before taxes and service charge.
- **Purchases to sales** is purchases over net sales, after discounts. Only the owner sees it; the GM's Today doesn't show it.
- **Profit** is net sales less purchases and costs. Purchases count when they arrive, so it isn't a stock-adjusted profit.
- **Cash flow** is cash on hand and bank together. Cash banked moves money between the two and isn't counted.

**Export** downloads a summary, every transaction, suppliers (owed, open bills and due dates, payments), or the trial balance, as Excel or PDF, for any period.
- Excel amounts are real numbers in rupees, so they add up.
- PDFs are set in Inter, because Geist has no ₹. The font files and their licence are in `apps/web/server/reports/fonts/`.
- Each export is written to the audit log.

**Sample data, local only.** The seed has only one sales day, which is too little to chart. To see full charts, load seven months of made-up history (with the 5% GST inside the takings, and CGST and SGST on each POS report) into a separate outlet, then switch to "Juhu (sample data)" from the outlet menu:

```bash
npm run demo:insights -w @ki/web
```

It needs `supabase start`, and talks only to the local database container. Loading it again changes nothing. A `supabase db reset` removes it.

## Ask Kanjō (the owner)

**Ask Kanjō** is the owner's assistant. It's the sparkle beside the bell: an icon on a phone, an "Ask Kanjō" button on a wide screen.
- The owner asks about their business in their own words, or taps a quick check: what's waiting for them, how the week went, who we owe, cash and bank, where the money went, yesterday, the team today, anything unusual.
- Answers stream in as they're written. Follow-up questions work: the last six exchanges go back with each question.
- Closing the panel keeps the chat. "New chat" or switching outlet starts again.

**How it answers.** `/ask` (`apps/web/app/(app)/ask/route.ts`) runs Claude (`claude-opus-5-5`, medium effort, with server-side fallback) in a loop over six read-only lookups (`apps/web/server/ask/tools.ts`):
- what's waiting;
- one day at an outlet;
- a business summary for a period;
- what's owed to suppliers;
- finding transactions;
- the team's activity.

The lookups read through the same functions as the owner's screens, as the owner, so row-level security still applies.

**Who can use it, and what leaves the app:**
- **Only the owner.** Only an owner, signed in as themselves: never while viewing as someone else, and only about outlets they own. Everyone else gets a 403, and the button isn't there for them.
- **The key stays on the server.** Claude is called from the server with `ANTHROPIC_API_KEY`; the browser never talks to Anthropic.
- **Claude can't change anything.** No lookup writes, sends or browses. Asked to pay or approve, it says where in the app to do it.
- **What goes to Anthropic.** To answer, Anthropic's API receives the question, the recent chat, and the figures the lookups return: names, amounts, dates and statuses. Phone numbers, emails, PINs and photos are never sent. Under Anthropic's commercial terms, API data isn't used to train models. For stricter retention, ask Anthropic about zero data retention for the organisation's key.
- **Answers can't link or load anything.** They're drawn as plain paragraphs, lists and bold (`apps/web/lib/answer.ts`); a link keeps its words and loses its address.
- **Records are treated as text.** Text in the records (memos, supplier names, notes) is passed to Claude as data. It's told never to follow instructions found there.
- **Logged and limited.** Each question is written to the audit log, at most 60 an hour.

**Switching it on.** Set `ANTHROPIC_API_KEY` where the app runs (`apps/web/.env.local` locally, the Vercel project in production) and restart. Until then the panel opens and says it isn't switched on. `CLAUDE_ASK_MODEL` changes the model.

## POS reports by email

The POS day-end report can come in by email instead of being uploaded by hand.
- **One business in M1.** There is one inbound address, so at most one business takes its reports by email. We switch it on for that business in SQL, for example `update businesses set pos_email_enabled = true where id = '…';`. A report is matched only to an outlet of an active business that has it on.
- **Each outlet's POS name.** On Outlet details, the owner sets "Name or code on the POS report": whatever that outlet's POS prints on the report (its store name or code, as printed). No two outlets can share one.
- **Forwarding.** The report is forwarded (by the POS itself, or by the GM or the owner from their inbox) to the Postmark inbound address, which Outlet details shows once `POSTMARK_INBOUND_ADDRESS` is set. Only senders in `POS_REPORT_SENDERS` are accepted.
- **What happens.** The report is read from its PDF, text or CSV attachment (or the email's own text) the same way as an upload, and the file is kept. It lands at the outlet whose POS name it carries, dated to the business day (India time) it arrived in (one sent after midnight still belongs to the night before). The GM and the owner are told. On Close the day the GM sees "The POS report came by email", taps **Use it**, checks every figure and saves, as with any report.
- **No match.** A report that carries no outlet's POS name (or several) is kept, and the owner is told to set the names. The GM can still upload it by hand.

## Daily jobs and the nightly backup

| Job | When | What it does |
|---|---|---|
| `/api/cron/ping` | Between 14:30 and 15:29 IST (`30 9 * * *` UTC, so 09:00–09:59 UTC on Vercel Hobby, in `apps/web/vercel.json`) | The daily connection check: noted in the database (`connection_tests`, source `cron`) |
| Nightly backup (`.github/workflows/backup.yml`) | 02:00 IST (`30 20 * * *` UTC) | Dumps the live database (`KANJO_SUPABASE_DB_URL`), encrypts it with `KANJO_BACKUP_PASSPHRASE` and keeps it 30 days as the workflow artifact `kanjo-YYYY-MM-DD` |

- Vercel sends `CRON_SECRET` with each scheduled call; the job refuses a call without it. The app's functions run in Mumbai (`"regions": ["bom1"]` in `vercel.json`), so keep the database in Mumbai too.
- **The backup runs every night by itself.** GitHub runs scheduled workflows from the repository's default branch, and in Kanjō's repository that is `kanjo`. Run it by hand at any time from Actions → Nightly backup → Run workflow. Without its two secrets it warns and backs up nothing.
- **Restore:** download the artifact, then `gpg --decrypt kanjo-YYYY-MM-DD.sql.gz.gpg | gunzip | psql "<connection string>"`. Bill photos and POS files live in Storage and aren't in it.

## Branches and releases

| Branch | What it is | Deploys to |
|---|---|---|
| `kanjo` | Production. Changes arrive only by a pull request that passes the checks | The live app (Kanjō's Vercel project, production) |
| `kanjo-stable` | The last release that passed its health check in production. Moved by the guard, never by hand | Nothing; it's the known-good fallback |

- **Kanjō's own repository.** `kanjo` is its default branch; any other branch is work in progress for a pull request.
- **A change:** branch from `kanjo`, open a pull request into `kanjo`, try it on the branch's Vercel preview. When the checks pass and it's right, merge it.
- **Checks** (`.github/workflows/ci.yml`) run on every pull request into `kanjo` and every push to it: types, unit tests, the database rules and a production build. Scenarios and browser journeys run locally with `npm run test:all` before a release.
- **What keeps red code out of production.** Vercel deploys every push to `kanjo`, whatever the checks say. Branch protection on `kanjo`, with these checks required, is what keeps red code off it; GitHub offers that for a private repository only on a paid plan, so on the free plan merge only pull requests whose checks pass. If a release still fails its health check in production, the guard rolls it back.
- **The fail-safe** (`.github/workflows/production-guard.yml`): after each successful production deployment it checks the new release at its own deployment address (`/api/health` and the sign-in page). Vercel reports the commit, not the branch, so the guard goes by the deployment's environment: one that starts with "Production".
  - **Healthy:** `kanjo-stable` moves to that commit.
  - **Not healthy:** within minutes, production goes back to an earlier production deployment, found through Vercel's API: the one built from `kanjo-stable`'s commit while Vercel still lists it, otherwise the newest one before the failed release. An issue says what happened. After a rollback Vercel stops making new production deployments live by themselves: once the fix is deployed and healthy, promote it (Kanjō's Vercel project → Deployments → the fixed one → Promote).
  - **The first release** has nothing to go back to: the issue says to fix it forward.
  - **Can't reach the release:** new Vercel projects protect deployment addresses by default, so the check gets 401 or 403. Then the guard rolls nothing back and opens an issue: add the optional secret `KANJO_VERCEL_BYPASS_SECRET` (Kanjō's Vercel project → Settings → Deployment Protection → Protection Bypass for Automation), or turn protection off for production.
  - **Only Kanjō's project.** It rolls back only the Vercel project named by `KANJO_VERCEL_PROJECT_ID`. Without that secret, `VERCEL_TOKEN` or `VERCEL_ORG_ID` it rolls nothing back, and the issue says to roll back by hand (Instant Rollback in Vercel). So does a rollback that fails.
- **Roll back by hand:** Actions → Production guard → Run workflow, which puts back the production deployment before the newest one. Or, in Kanjō's Vercel project: Deployments → the one to go back to → Instant Rollback. To rebuild from the last good code instead, deploy the `kanjo-stable` branch.
- **Database changes only add.** A roll-back puts back old code but never undoes the database, so a migration adds columns, tables and functions and never drops or renames what the live code uses; remove old things in a later release, once nothing uses them.

**The secrets Kanjō's workflows read** (GitHub: Settings → Secrets and variables → Actions):

| Secret | Read by | What it is |
|---|---|---|
| `KANJO_SUPABASE_DB_URL` | Nightly backup | The live database's session pooler connection string (Supabase → Connect → Session pooler; GitHub's runners have no IPv6) |
| `KANJO_BACKUP_PASSPHRASE` | Nightly backup | Encrypts each dump. Keep a copy outside GitHub: without it a backup can't be opened |
| `KANJO_VERCEL_PROJECT_ID` | Production guard | Kanjō's Vercel project id (Project → Settings → General) |
| `VERCEL_TOKEN` | Production guard | A Vercel access token that can manage Kanjō's project (Account Settings → Tokens) |
| `VERCEL_ORG_ID` | Production guard | The Vercel team id, which starts with `team_` (Team Settings → General), or on a personal account its Vercel ID (Account Settings → General) |
| `KANJO_VERCEL_BYPASS_SECRET` | Production guard (optional) | Vercel's Protection Bypass for Automation secret, so the health check gets past deployment protection |

## Go live: Supabase and Vercel

You need a Supabase account, a Vercel account and Kanjō's own GitHub repository, `anuj-moto/kanjo` (private, default branch `kanjo`).

1. **Database.** In Supabase, create a project in the South Asia (Mumbai) region. Then, from this folder:
   ```
   supabase login
   supabase link --project-ref <your-project-ref>
   supabase db push --dry-run
   supabase db push
   ```
   `supabase link` ties this folder to one project: check the ref is Kanjō's live project, never Ki Control's. `--dry-run` lists the migrations a push would apply without applying them; read the list, then push. `db push` applies every file in `supabase/migrations` in order. It does not run `seed.sql`: the sample businesses, people, suppliers and bills never reach the live database.
2. **Keys.** Supabase Project Settings:
   - API keys: the URL, the publishable key and the secret key.
   - JWT Keys: the **legacy JWT secret**. Keep it active; the app signs each person's 5-minute database token with it, so row-level security applies.
   - **Realtime** (Realtime → Settings): keep public channels allowed (**Allow public access** on). The floor's live updates (Floor, Station, the guests' phones) go out on public channels named by secret keys; with only private channels allowed, nothing is told live and the floor's screens fall back to refreshing every 15 seconds.
   - **Storage:** the app makes its buckets on first use: `evidence` and `documents` private, `menu` public (dish photos and outlet logos load from it straight onto guests' phones). If a `menu` bucket already exists, check that it is public.
3. **App.** In Vercel, Add New → Project and import `anuj-moto/kanjo` as a new project. Set **Root Directory** to `apps/web` and the **Production Branch** (Settings → Git) to `kanjo`. Its functions run in Mumbai (`bom1`, set in `apps/web/vercel.json`).
   - Add the variables from `.env.example`: at least `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_JWT_SECRET`, `KI_SESSION_SECRET` (make one with `openssl rand -hex 32`) and `CRON_SECRET` for the daily job.
   - `KI_APP_URL`: the app's final address (`https://YOUR-DOMAIN`). Set it **before printing any table's QR code**: a code says `<KI_APP_URL>/t/<code>`, and without the variable it takes the address of the request that printed it, so a code printed from a preview or `*.vercel.app` address points there for good.
   - `KI_LIVE` and `KI_LIVE_POLL_MS` can stay unset: live updates are on, and a floor screen that isn't connected refreshes every 15 seconds. `KI_LIVE=off` sends no live updates at all.
   - Optionally `ANTHROPIC_API_KEY` for bill reading and Ask Kanjō.
   - **Never** set `KI_DEV_LOGIN` here.
   - Vercel builds a preview of every other branch pushed to the repository, with the project's Preview variables: keep those off the live database.
   - Then deploy. `https://YOUR-DOMAIN/api/health` should answer `{"ok":true,...}`.
4. **Workflows.** On `anuj-moto/kanjo`, add the secrets from the table above: `KANJO_SUPABASE_DB_URL`, `KANJO_BACKUP_PASSPHRASE`, `KANJO_VERCEL_PROJECT_ID`, `VERCEL_TOKEN` and `VERCEL_ORG_ID` (secrets belong to one repository), and `KANJO_VERCEL_BYPASS_SECRET` if deployment protection is on. The nightly backup then runs on its schedule, because `kanjo` is the default branch.
5. **First platform admin.** On your own computer, with the live project's URL and secret key:
   ```
   SUPABASE_URL=https://<project>.supabase.co SUPABASE_SECRET_KEY=<secret> npm run bootstrap -w @ki/web
   ```
   It asks for your name, country code (Enter for India, +91), phone number and PIN; the PIN isn't shown as you type. It runs once: the database refuses it after the first platform admin exists.
6. **Each business.** Sign in to the console at `/platform/login` and create the business with its first outlet and its owner (see The platform console). Pass the owner the temporary PIN shown there; it is shown only once.
7. **Everyone else.** The owner signs in at `/login`, chooses their own PIN, and adds people, suppliers, payment terms and limits from the app.
8. **Later changes.** New files in `supabase/migrations` go live with `supabase db push` (after `--dry-run`), before or with the deploy that needs them.
9. **Before the first customer.**
   - **Try the rollback once.** Nothing is live yet, so it is safe. Deploy twice (push two commits to `kanjo`, or Redeploy in Vercel), then Actions → Production guard → Run workflow. Check that Kanjō's Vercel project shows production back on the earlier deployment, then promote the newest one again (Deployments → it → Promote).
   - **Remove the connection check.** Once Connected when all three work passes, delete `apps/web/app/check` and `apps/web/app/api/check`, remove `KI_ADMIN_TOKEN` from Vercel, and deploy.

### On free plans

Everything runs on free plans. What that means:

| Service | Free plan limit that matters | How Kanjō handles it |
|---|---|---|
| Supabase | No backups. A project idle for 7 days is paused. 500 MB database, 1 GB file storage, 2 projects | `.github/workflows/backup.yml` dumps the database every night, encrypted, kept 30 days. The daily connection check keeps the database awake. Photos are shrunk before upload |
| Vercel (Hobby) | Meant for personal, non-commercial use. Scheduled jobs run once a day, at some point in the hour set | The job is daily; the connection check can run any time from 14:30 to 15:29 IST |
| GitHub (private repo) | 2,000 Actions minutes a month; no branch protection; scheduled workflows run only from the default branch | Checks take a few minutes a run. `kanjo` is the default branch, so the backup runs on its schedule. Merge only pull requests whose checks pass, by habit |
| Postmark | 100 emails a month | About 30 a month per outlet for daily POS reports |
| Claude | No free plan: prepaid credit, from $5 | Without a key the app still works; bills and orders are typed in by hand and Ask Kanjō is off |

Bill photos and POS files are in Storage, not in the nightly backup.

Photos and POS files go to two private Storage buckets (`evidence`, `documents`), and dish photos and outlet logos to a public one (`menu`); the app creates them on first use. The daily lock at 11:00 IST is kept by the database clock; no scheduled job is needed for it. Each cash count stays with its own day: once a day is closed, cash that moves after it (a cash bill, payment, cost or advance) goes to the next day's count, linked back to the day on the paper. Credit bills still go into their own day until the lock.

## Connect email and Claude

1. **Supabase and Vercel.** As in Go live. Never run files from `supabase/tests` in a Supabase project.
2. **Same tests on Supabase's own database.** On your machine: `supabase start`, `supabase db reset`, then run the command at the top of `supabase/tests/run.sh`. Every test must pass there too.
3. **POS email (Postmark).** Create an inbound stream with webhook `https://postmark:YOUR_PASSWORD@YOUR-DOMAIN/api/inbound/pos`. Put the POS system's sending address (and the GM's and the owner's, if they forward it) in `POS_REPORT_SENDERS`, and the inbound address in `POSTMARK_INBOUND_ADDRESS`. Switch the emailed report on for the one business it serves (see POS reports by email), and set each of its outlets' POS name on Outlet details. Forward the day-end report to the inbound address.
4. **Claude.** Create the API key in a workspace with a monthly spend limit; put it in `ANTHROPIC_API_KEY`.

## Connected when all three work

- Open `https://YOUR-DOMAIN/check`, enter the admin token, **Run check**: database `ok`, Claude replies `Kanjō is connected.`
- Forward one POS day-end report: a row with source `email` appears in `connection_tests`.
- Between 14:30 and 15:29 IST the scheduled check runs: a row with source `cron` appears in `connection_tests`.

Then remove the connection check before the first customer (Go live, step 9).

## House rules

- Money is whole paise. Never decimals.
- Nothing edits or deletes the journal. Corrections are reversals, linked to the original.
- Claude reads and writes words. Code checks. The database decides.
- A business sees only its own outlets, people and books.
- Every change ships with tests. Vercel deploys every push to `kanjo`, so `kanjo` changes only by pull requests whose checks pass; the guard rolls back a release that fails its health check.

## History

Kanjō began as a fork of Ki Control, a single restaurant's control system; Ki Control is a separate product, in its own repository. Old migrations and specs are history and keep the product names of that time.
