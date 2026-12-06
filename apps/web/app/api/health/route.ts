export async function GET(): Promise<Response> {
  return Response.json({ ok: true, at: new Date().toISOString() });
}
