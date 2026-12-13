'use client';
import { useState } from 'react';
import { PlugZap } from 'lucide-react';
import { PRODUCT_NAME } from '@/lib/brand';
import { KanjoMark } from '@/components/kanjo/brand';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';

/** Phase 0 diagnostic: with the admin token, checks the app reaches the database and Claude. */
export default function Home() {
  const [token, setToken] = useState('');
  const [out, setOut] = useState('');
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    setOut('Checking…');
    const r = await fetch(`/api/check?token=${encodeURIComponent(token)}`);
    setOut(r.ok ? JSON.stringify(await r.json(), null, 2) : `Refused (${r.status})`);
    setBusy(false);
  }
  return (
    <main className="mx-auto max-w-lg px-5 pt-[14vh] pb-12">
      <KanjoMark size="lg" />
      <h1 className="mt-6 font-title text-xl font-medium">{PRODUCT_NAME}</h1>
      <p className="mt-1.5 text-muted-foreground">Phase 0 check: app → database → Claude.</p>
      <div className="mt-6">
        <Label htmlFor="token" className="sr-only">
          Admin token
        </Label>
        <Input
          id="token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="Admin token"
          type="password"
        />
      </div>
      <Button size="lg" className="mt-3" disabled={busy} onClick={run}>
        {busy ? <Spinner aria-hidden /> : <PlugZap aria-hidden />}Run check
      </Button>
      {out ? (
        <Card className="mt-6 p-4">
          <pre className="text-sm whitespace-pre-wrap">{out}</pre>
        </Card>
      ) : null}
    </main>
  );
}
