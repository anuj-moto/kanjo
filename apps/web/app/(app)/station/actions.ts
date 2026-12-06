'use server';
import { type FloorResult, atOutlet, floorActor, readyTicket, setDishAvailable, startTicket } from '@/server/floor';
import { canCook } from '@/server/session';

// The Station's changes: Start and Ready on a whole ticket, and a dish sold out or back on. The gate first, then that
// the ticket or dish belongs to this outlet, then the database function with the signed-in person as p_by.

const cooking = () => floorActor(canCook, 'Working a station is not one of your duties here.');

export async function moveTicket(ticket: number, to: 'preparing' | 'ready'): Promise<FloorResult> {
  const a = await cooking();
  if ('ok' in a) return a;
  if (to !== 'preparing' && to !== 'ready') return { ok: false, message: 'That ticket isn’t on this station.' };
  const no = await atOutlet(a, 'ticket', [ticket]);
  if (no) return no;
  return to === 'preparing' ? startTicket(a.by, ticket) : readyTicket(a.by, ticket);
}

export async function markDish(dish: string, available: boolean): Promise<FloorResult> {
  const a = await cooking();
  if ('ok' in a) return a;
  if (typeof available !== 'boolean') return { ok: false, message: 'That dish isn’t on the menu.' };
  const no = await atOutlet(a, 'dish', [dish]);
  if (no) return no;
  return setDishAvailable(a.by, dish, available);
}
