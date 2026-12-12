# Restaurant platform: one product for the floor and the money

Status: design, for approval. Date: 6 December 2026. Branch: `worktree-restaurant-operations`.

## Intent and why

Kanjō was built for one restaurant group and does the financial controls: supplier bills, orders, payments, the
day close, the books and the owner's view. It is now becoming a **B2B product sold to many restaurants**, run by us as
a platform. It also takes a step onto the floor: guests order from their table by scanning a QR code, the kitchen
cooks from a screen, staff serve and take payment, and every one of those steps feeds the financial side
automatically. **One product, everything talking to each other.** There is no separate "finance" and "operations"
product; every outlet gets all of it.

## Goals

1. **Many businesses on one platform.** Each business (a restaurant or a group) has its own outlets, people, limits and
   data, walled off from every other business.
2. **A platform console** for us: create a business, its first outlet and its owner; see and suspend businesses.
3. **No client-specific product.** No previous owner's name and no previous client's restaurant name in the product.
   Roles are generic. The product name lives in one place.
4. **Any market.** Currency, time zone, business-day cutoff and lock time, phone country, VAT and service charge are
   settings of each business. The previous client's country is the default, as today.
5. **Restaurant operations:** menu, tables with QR codes, guest ordering without an account, a kitchen screen with
   timers, a service role, bill requests, table bills and payment at the table.
6. **The two sides wired together:** an outlet's paid table bills become its day-close sales report, its cash taken at
   tables is in the expected cash, its cancelled dishes are voids that need reasons, and the books post as today.

## Non-goals (this round)

- Restaurants signing themselves up, trials, our own subscription billing, a marketing website (the "selling it"
  project, later).
- Payment of the bill by the guest on their phone, card terminals integrated with the app, receipt printers.
- Reservations, delivery and takeaway, loyalty, inventory and recipes, staff rota and payroll.
- Slack and the POS email per business. They stay platform-level and switched off for new businesses until the
  "selling it" project. The existing pilot keeps them.
- New Insights reports for operations (top dishes, table turns). Sales already reach Insights through the day close.

## Anti-goals (failures even if it works)

- Any person seeing or changing another business's data, or a guest reaching anything beyond their own table's visit.
- Breaking the running pilot: its outlet, people, PINs and books must keep working through the change.
- Weakening the ledger: entries stay append-only and sealed; every control in place today still applies.
- A day that can close while a table is still eating or unpaid.
- A kitchen fed prank orders from a photographed QR code.

## Decisions

Theirs (the product owner's):

- One product, finance and operations together.
- The guest flow: scan the table's QR code, see the restaurant's menu, order without paying, see a preparation timer,
  the kitchen prepares and the dish is delivered, the guest asks for the bill, staff are notified.
- New businesses are set up by us from a platform console (not self sign-up, for now).
- B2B platform run by us for the restaurants.

Mine (as designer; open to correction):

- **Tenancy in one database** with a business on every outlet and row-level security as today, over a database or a
  schema per business (see Approaches).
- **Who opens a table** is an outlet setting with three choices: the waiter opens it; the guest's first order waits for
  a waiter to confirm at the table (**default**); open ordering.
- **Sales source** is an outlet setting: this product's table bills (default for new outlets) or another POS's report
  (the existing import, kept for outlets switching over; the pilot starts here).
- Payment is taken by staff at the table and recorded by method (cash, card, transfer, split across methods).
- Live updates by Supabase Realtime broadcast pings, with polling as a fallback.

## Approaches considered

**Tenancy.** (1) One database, `business_id` on outlets, row-level security through memberships: cheap to run, one set
of migrations, fits the free plans, and the security model already scopes by outlet. (2) A Supabase project per
business: strongest isolation, but the free plan allows two projects and every migration runs N times. (3) A schema per
business: isolation without extra projects, but every function and policy is duplicated per schema. **Chosen: (1).**

**Onboarding.** (A) We set each business up from a platform console. (B) Restaurants sign up on a website with
verification and trials. **Chosen: A** (theirs); B comes with "selling it".

**Shape of the product.** Two products (finance; operations) sold separately, possibly two apps; or one product.
**Chosen: one product** (theirs): one sign-in, one set of people and outlets, data flows between the parts without
re-typing.

**Live updates.** Polling every few seconds (simple, but many requests on Vercel's free plan from kitchen screens and
every guest phone); Supabase Realtime with row access (needs Supabase Auth, which the app does not use); Realtime
broadcast "something changed" pings on unguessable channel names, then a normal fetch through the server. **Chosen: the
broadcast pings**, polling every 15 s as a fallback.

## Part A: the platform foundation

### A1. Businesses and tenancy

- New table `businesses`: name, status (`active`, `suspended`), the market settings (A2), created by and when.
- `outlets.business_id` (required). Outlet names are unique **within a business**, not globally.
- **Limits per business:** `policies` gains `business_id`; `policy_in_force`, `policy_value` and the limits screens
  read the outlet's business. The current global `policy-1.0` becomes each business's starting limits.
- Owners belong to a business: adding an outlet checks the person owns an outlet **in the same business**, and the new
  outlet joins that business.
- People stay one account per phone number. A person belongs to the businesses their memberships say (normally one).
- Row-level security keeps scoping by outlet membership; every new table carries `outlet_id` (or `business_id`) and the
  same kind of policy. A database test proves a person in business A sees nothing of business B, table by table.
- A suspended business: its people cannot sign in; its data stays.

### A2. Market settings, per business

| Setting                        | Default                                   | Used by                                                            |
| ------------------------------ | ----------------------------------------- | ------------------------------------------------------------------ |
| Currency (ISO code) and locale | the previous client's currency and locale | every amount shown, typed and exported; messages from the database |
| Time zone (IANA)               | the old city's time zone                  | business day, clocks, the morning job                              |
| Business-day cutoff            | 06:00                                     | which day an entry belongs to                                      |
| Day lock time                  | 11:00 next day                            | when a day stops taking entries                                    |
| Phone country                  | the old country code                      | reading typed phone numbers                                        |
| VAT rate                       | 7.5%                                      | table bills                                                        |
| Service charge                 | 0% (off)                                  | table bills                                                        |

- Amounts stay in minor units in the database (the `_kobo` columns keep their names; renaming 951 places is churn
  with no value). Showing and reading money goes through one currency-aware formatter and parser; the rule that "12.5"
  is refused as ambiguous stays.
- **The database's day functions become outlet-aware:** `business_date_for(outlet, at)` and `lock_instant(outlet, date)`
  read the outlet's business. Every function that used the one-time-zone versions is redefined to pass its outlet.
  The one-time-zone versions stay for one release so running code is not broken mid-deploy, then go.
- The server's old city-named date and clock helpers become per-outlet equivalents fed from the viewer's outlet.
- Country presets in the console fill the settings: the previous client's country (its currency, the old city's time
  zone, the old country code, VAT 7.5%), India (INR, Asia/Kolkata, +91, GST 5% on restaurant service), Other (choose
  each).

### A3. The platform console

- **Platform admins** are people with a platform flag, separate from any business; they have no membership, so
  row-level security shows them no business data. Their sign-in is a separate page, `/platform/login`, with phone and
  PIN like everyone else. The first one is created by a one-time script (the existing bootstrap script, repurposed).
- Screens under `/platform`:
  - **Businesses:** name, country, outlets, status, created.
  - **New business:** business name and country preset (fills A2); first outlet name; owner's name and phone. The
    owner gets a temporary PIN, shown once to the admin to pass on; the owner must choose their own at first sign-in
    (the existing temporary-PIN rule).
  - **A business:** its settings (A2), its outlets with their sales source and table-opening setting, add an outlet,
    suspend or reactivate.
- Console actions go through server functions that check the platform flag and write an audit entry.

### A4. A generic product

- Every mention of the previous owner by name in screens, alerts, Ask Kanjō's instructions, database messages and tests
  becomes the role: "the owner", "Owner". Where a person's name helps, it is their real display name from the data.
- The previous client's restaurant name disappears from the product. The product name ("Kanjō") and the
  assistant's name ("Ask Kanjō") come from one constant, so a rename is one change. The guest-facing pages carry the
  **restaurant's** name.
- Demo and seed data get generic names (none of the previous client's).

### A5. Moving existing data

- One migration creates a business for the existing outlets (settings = today's defaults, the previous client's; name
  taken from the first outlet, renamable in the console), attaches every outlet and the existing limits to it, and sets
  each existing outlet's sales source to "another POS" so the pilot's day close is unchanged.
- The live London database gets this through the normal `db push`, with a check that the pilot's five accounts still
  sign in and its books still balance.

## Part B: restaurant operations

### B1. Menu (owner and manager)

- Categories (ordered) and dishes: name, short description, price, preparation minutes, available on/off, optional
  photo, order within its category. Prices include or exclude VAT per the business setting (default: VAT added on the
  bill).
- A dish switched off disappears from guests' menus at once. Changing a price never changes an order already placed.

### B2. Tables and QR codes

- Tables per outlet: a name or number, an optional area (Terrace, Bar), seats.
- Each table has an unguessable token; its QR code opens `/t/<token>`. The manager prints a sheet of QR codes; a
  token can be replaced if a code is misused.

### B3. Guest ordering (no account)

- `/t/<token>` shows the restaurant's name, the table, and the menu. The guest builds an order and places it; nothing
  is paid upfront.
- A **table visit** starts with the first order (or when the waiter opens the table) and ends when the bill is paid.
  Every phone at the table orders into the same visit.
- Table-opening setting (decision above): with the default, the first order shows "A waiter will confirm your order"
  until a service person confirms it at the table; later orders go straight to the kitchen.
- After placing: the order's status (received, preparing, ready, served) and a timer. The estimate is the longest
  preparation time among the order's dishes, counting down from when the kitchen taps Start.
- The guest can order more and can **ask for the bill**, which notifies service.
- Guests reach only the menu and their own visit, through the server; rate limits stop floods; the token alone never
  reveals another table.

### B4. Kitchen screen (kitchen duty)

- A tablet screen of tickets by table, oldest first: **New**, **Preparing** (with its timer), **Ready**.
- Start sets the guest's timer running; Ready notifies service. A dish can be marked unavailable from here (switches it
  off on the menu).

### B5. Service (service duty)

- A floor view of the outlet's tables and their state: free, ordering, waiting for confirmation, preparing, ready to
  serve, served, bill asked.
- Notifications: order to confirm, food ready, bill asked.
- Actions: open a table (when the setting asks for it), confirm a first order and record the number of guests, mark
  served, cancel a dish (before Start: removed; after Start: a void needing a reason), show the bill, take payment.

### B6. Table bills and payment

- A visit's bill lists every served or ordered dish, VAT and service charge per the business settings.
- Discounts: a manager or the owner, with a reason; over the business's discount limit, the owner (a new limit beside
  the others).
- Payment is recorded by staff: method (cash, card, transfer), split across methods allowed, the amounts must cover
  the bill. Paid closes the visit and frees the table.
- A bill can be reopened only by a manager, with a reason, before the day closes.

### B7. Wired into the money side

- For an outlet whose sales source is this product, **Close the day builds the sales report from the day's paid
  bills**: gross, discounts, VAT (taxes), covers (guests recorded), bills count, card, cash, transfer, and voids (dishes
  cancelled after Start) with their reasons. It is saved as a POS report with source `tables`, so the rest of the close
  (card slip match, banking, blind cash count, the owner's approvals) runs unchanged.
- A day cannot close while any visit is open or unpaid ("a table is still open" joins the close's checks).
- Cash taken at tables is part of the expected cash at the count, through that sales report as today.
- The day's sales, cash and card figures on the owner's Today screen and in Insights come from the same report, so the
  floor and the books never disagree.
- For an outlet whose sales source is another POS, the existing report upload or email stays as it is.

### B8. Live updates

- After any change to an outlet's orders or visits, the server broadcasts a ping on that outlet's channel and the
  visit's channel (names derived from unguessable tokens). Kitchen, floor and guest screens refetch through the server
  on a ping, and every 15 s regardless.

## Roles

| Role / duty                 | Finance (today)              | Operations (new)                                                  |
| --------------------------- | ---------------------------- | ----------------------------------------------------------------- |
| Owner                       | everything in their business | everything; menu, tables, settings                                |
| Manager (GM)                | as today                     | menu, tables, discounts, reopen a bill, service and kitchen views |
| Accountant                  | as today                     | sees bills and sales; no floor actions                            |
| Staff: receiving / ordering | as today                     | none                                                              |
| Staff: kitchen (new duty)   | none                         | kitchen screen                                                    |
| Staff: service (new duty)   | none                         | floor view, confirm, serve, bill, payment                         |
| Guest (no account)          | none                         | menu, own table visit, ask for the bill                           |
| Platform admin              | none in any business         | the console                                                       |

## Constraints

- Free plans for the pilot: one Supabase project (London) for production, Vercel Hobby. Keep request volume modest
  (the broadcast design above).
- Migrations add; anything the running code uses is removed only in a later release.
- Next.js 16 App Router conventions already in the codebase; server actions for staff, route handlers for guests.
- Every money figure in minor units; every posting through the existing ledger functions.
- All tests and checks run once at the end of the build: unit, database, scenarios, browser, type check, and the
  simulated week extended with a service night.

## Testing

- **Database:** tenancy isolation (A against B on every table); per-business limits and day functions in another
  time zone; guest access limited to its visit; a day refused to close with an open visit; the sales report from bills.
- **Scenarios:** console creates a business and its owner signs in; a business in India (INR, Asia/Kolkata) closes a day
  with the right dates and amounts; the full guest flow from QR to paid bill to day close.
- **Browser:** a guest orders on a phone, the kitchen starts and finishes, service confirms, serves and takes payment.
- **Simulator:** a service night per day at 60 to 120 covers beside the existing bills, ending in a day close fed from
  the table bills.

## Left to the builder

- Screen layouts within the existing design system; the QR sheet's print layout.
- Exact table and column names, indexes, the token format and length, rate-limit numbers.
- How tickets group dishes, and how a part-served order shows.

## Phasing

1. **Part A** (foundation), shippable alone: the pilot keeps working as one business in the console.
2. **Part B** (operations), on top: an outlet switched to "this product" as its sales source runs the floor and closes
   its day from its bills.
