'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { getViewer } from '@/server/session';
import { type TableInput, type TableResult, moveTable, replaceTableCode, saveTable } from '@/server/tables';

// The tables screen's changes. Each one checks who is asking in server/tables.ts (the owner or the GM of a floor outlet,
// as themselves) before the database checks again.

async function viewer() {
  const v = await getViewer();
  if (!v?.outlet) redirect('/login');
  return v;
}
const done = (r: TableResult) => {
  if (r.ok) revalidatePath('/', 'layout');
  return r;
};

export async function saveTableAction(input: TableInput): Promise<TableResult> {
  return done(
    await saveTable(await viewer(), {
      id: input?.id ? String(input.id) : null,
      label: String(input?.label ?? ''),
      seats: String(input?.seats ?? ''),
      active: input?.active === true,
    }),
  );
}
export async function moveTableAction(id: string, d: number): Promise<TableResult> {
  return done(await moveTable(await viewer(), String(id), Number(d) < 0 ? -1 : 1));
}
export async function replaceCodeAction(id: string): Promise<TableResult> {
  return done(await replaceTableCode(await viewer(), String(id)));
}
