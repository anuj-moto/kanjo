// The read behind a live screen (GET …/feed): built by B4 (live updates), whole already. The screen sends back the ETag
// it last saw; while nothing has changed (the same `rev`) the answer is an empty 304, so polling stays cheap. Neither
// answer is ever stored by a browser or a cache. Server only, like everything in server/.

/** `rev` as a strong ETag: quoted, with only the characters an ETag may hold. */
const etagOf = (rev: string) => `"${rev.replace(/[^\x21\x23-\x7e]/g, '')}"`;

/** Whether an If-None-Match header names this ETag: one of its list, weak or strong, or `*`. */
function matches(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch
    .split(',')
    .map((t) => t.trim().replace(/^W\//, ''))
    .some((t) => t === '*' || t === etag);
}

/** 304 when the client already has `rev`; otherwise the JSON of `await body()`. Both carry the ETag and `no-store`. */
export async function feed(request: Request, rev: string, body: () => Promise<unknown>): Promise<Response> {
  const etag = etagOf(rev);
  const headers = { ETag: etag, 'Cache-Control': 'no-store' };
  if (matches(request.headers.get('If-None-Match'), etag)) return new Response(null, { status: 304, headers });
  return Response.json(await body(), { headers });
}
