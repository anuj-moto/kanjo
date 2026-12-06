'use server';
import { revalidatePath } from 'next/cache';
import { getViewer } from '@/server/session';
import { markRead } from '@/server/notifications';

/** Seen: everything shown to this person counts as read. The owner viewing as someone else changes nothing. */
export async function readAll() {
  const v = await getViewer();
  if (!v?.outlet || v.readOnly) return;
  await markRead(v.signedIn.id);
  revalidatePath('/', 'layout');
}
