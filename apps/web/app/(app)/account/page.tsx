import { prettyPhone } from '@kanjo/core';
import { SUPPORT_LINE } from '@/lib/brand';
import { has, requireViewer } from '@/server/session';
import { select } from '@/server/db';
import { ChoosePinForm } from '@/components/kanjo/auth/pin-forms';
import { Avatar } from '@/components/kanjo/brand';
import { dayOf, initials, plainName, roleLabel } from '@/components/kanjo/format';
import { ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { ThemeChoice } from '@/components/kanjo/theme-choice';
import { Card } from '@/components/ui/card';

/** Everyone's own account: who they are signed in as, how the app looks on this device, and changing their PIN. */
export default async function MyAccount() {
  const v = await requireViewer();
  const [me] = await select<{ phone: string | null; pin_set_at: string | null }>(
    { personId: v.signedIn.id },
    'people?select=phone,pin_set_at',
  );
  const roles = v.roles.map((r) => roleLabel(r, v.duties)).join(' and ');
  return (
    <div className="max-w-md">
      <PageHeader
        title="My account"
        subtitle={`${plainName(v.signedIn.display_name)}, ${roles} at ${v.outlet.name}.`}
      />
      <Card className="flex-row items-center gap-4 p-4">
        <Avatar text={initials(v.signedIn.display_name)} size="lg" />
        <div className="min-w-0">
          <div className="truncate text-lg font-semibold">{plainName(v.signedIn.display_name)}</div>
          <div className="truncate text-sm text-muted-foreground">{roles}</div>
        </div>
      </Card>
      <ListCard className="mt-3 px-4">
        <Row label="Signs in with">
          <span className="figures">{me?.phone ? prettyPhone(me.phone) : 'No phone number yet'}</span>
        </Row>
        <Row label="PIN">{me?.pin_set_at ? `Set ${dayOf(me.pin_set_at)}` : 'Not set'}</Row>
      </ListCard>
      <Section title="Appearance" description="Light, dark, or the same as this phone. Kept on this device.">
        <ThemeChoice />
      </Section>
      {v.readOnly ? null : (
        <Section title="Change my PIN">
          <Card className="p-5">
            <ChoosePinForm askOld />
          </Card>
        </Section>
      )}
      {/* Only the team that runs the product changes an owner's own details; everyone else asks the owner. */}
      <p className="mt-6 text-sm text-muted-foreground">
        To change your phone number or name, {has(v, 'owner') ? SUPPORT_LINE : 'ask the owner'}.
      </p>
    </div>
  );
}
