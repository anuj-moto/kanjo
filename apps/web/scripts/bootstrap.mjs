// One-time setup of a fresh live database: the first platform admin, who signs in to the platform console at
// /platform/login and sets up every restaurant business from there (each with its first outlet and its owner).
// Run it once after `supabase db push`, from a computer you trust:
//   SUPABASE_URL=https://<project>.supabase.co SUPABASE_SECRET_KEY=<secret key> npm run bootstrap -w @kanjo/web
// (or put both in apps/web/.env.production.local, which is never committed). Nothing typed here is saved anywhere but
// the live database; the PIN is never shown or printed, and the database keeps only its bcrypt hash. Once any platform
// admin exists the database refuses another run, and so does this script, politely.
import readline from 'node:readline';

const url = process.env.SUPABASE_URL?.replace(/\/$/, '');
const key = process.env.SUPABASE_SECRET_KEY;
if (!url || !key) {
  console.error('Set SUPABASE_URL and SUPABASE_SECRET_KEY for the live project first.');
  process.exit(1);
}
if (/127\.0\.0\.1|localhost/.test(url))
  console.warn('Note: this is a local database. The live one is your *.supabase.co project.\n');
const headers = {
  apikey: key,
  ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}),
  'Content-Type': 'application/json',
};
const ALREADY =
  'A platform admin is already set up, so there is nothing to do here. Sign in at /platform/login; another admin can be added in the database.';

// Before asking anything: is there an admin already? (If this can't be read, the database still refuses at the end.)
try {
  const res = await fetch(`${url}/rest/v1/platform_admins?select=person_id&limit=1`, { headers });
  if (res.ok && (await res.json()).length > 0) {
    console.log(ALREADY);
    process.exit(0);
  }
} catch {
  /* asked again by the database below */
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
const ask = (q) => new Promise((resolve) => rl.question(q, (a) => resolve(a.trim())));
// Typed but not shown: the PIN never appears on screen or in the terminal's history.
const askHidden = (q) =>
  new Promise((resolve) => {
    const write = rl._writeToOutput;
    rl._writeToOutput = (s) => {
      if (s.startsWith(q)) write.call(rl, q);
    };
    rl.question(q, (a) => {
      rl._writeToOutput = write;
      process.stdout.write('\n');
      resolve(a.trim());
    });
  });
const stop = (message) => {
  console.error(`${message} Nothing was created.`);
  rl.close();
  process.exit(1);
};

// The same rule the app uses (core normalizePhone): a leading + or 00 carries its own code; otherwise the country
// code goes in front and the national trunk 0 is dropped.
const phoneOf = (typed, dial) => {
  const raw = typed.trim(),
    digits = raw.replace(/\D/g, ''),
    code = dial.replace(/\D/g, '');
  if (!raw) return null;
  let e164;
  if (raw.startsWith('+')) e164 = `+${digits}`;
  else if (raw.startsWith('00')) e164 = `+${digits.slice(2)}`;
  else if (digits.startsWith(code) && digits.length >= code.length + 9) e164 = `+${digits}`;
  else {
    const national = digits.replace(/^0+/, '');
    if (national.length < 7) return null;
    e164 = `+${code}${national}`;
  }
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
};
// "+91 98765 43210" for an Indian number, anything else as stored.
const pretty = (e164) => (/^\+91\d{10}$/.test(e164) ? `+91 ${e164.slice(3, 8)} ${e164.slice(8)}` : e164);
// The same PIN rule as the app (core pinProblem).
const pinProblem = (pin) => {
  if (!/^\d+$/.test(pin)) return 'A PIN is digits only.';
  if (pin.length !== 6) return 'A PIN is 6 digits.';
  if (/^(\d)\1+$/.test(pin)) return 'Pick a PIN that isn’t one digit repeated.';
  const steps = [...pin].slice(1).map((d, i) => Number(d) - Number(pin[i]));
  if (steps.every((s) => s === 1) || steps.every((s) => s === -1))
    return 'Pick a PIN that isn’t a straight run like 123456.';
  if (/^(\d\d)\1\1$/.test(pin) || /^(\d{3})\1$/.test(pin)) return 'Pick a PIN that isn’t a short pattern repeated.';
  return null;
};

console.log(`Setting up the first platform admin on ${url}\n`);
const name = (await ask('Your name (for example Priya Sharma): ')).replace(/\s+/g, ' ');
if (name.length < 2) stop('Give a name of at least 2 characters.');
const dial = (await ask('Your country code (press Enter for India, +91): ')).replace(/\D/g, '') || '91';
const phone = phoneOf(await ask('Your phone number (for example 98765 43210): '), dial);
if (!phone) stop('That phone number can’t be read. Try again with the full number.');
if (phone.startsWith('+91') && phone.length !== 13) stop('An Indian number has 10 digits after +91.');
const pin = await askHidden('Your PIN, 6 digits (not shown): ');
const problem = pinProblem(pin);
if (problem) stop(problem);
const again = await askHidden('The same PIN again: ');
if (pin !== again) stop('The two PINs aren’t the same.');
const ok = await ask(`\nMake ${name} (${pretty(phone)}) the first platform admin? Type yes: `);
rl.close();
if (ok.toLowerCase() !== 'yes') {
  console.log('Nothing was created.');
  process.exit(0);
}

const res = await fetch(`${url}/rest/v1/rpc/bootstrap_platform_admin`, {
  method: 'POST',
  headers,
  body: JSON.stringify({ p_name: name, p_phone: phone, p_pin: pin }),
});
const text = await res.text();
if (!res.ok) {
  let msg = text;
  try {
    msg = JSON.parse(text).message ?? text;
  } catch {
    /* plain text */
  }
  if (/admin/i.test(msg) && /already|exists/i.test(msg)) {
    console.log(ALREADY);
    process.exit(0);
  }
  console.error(`Not created: ${msg}`);
  process.exit(1);
}
console.log(
  `\nDone. ${name} can sign in at /platform/login with ${pretty(phone)} and the PIN just typed, then set up the first business.`,
);
