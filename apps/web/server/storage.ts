import { env } from '../lib/env';
import { headers } from './db';

// Bill and goods photos live in a private bucket that only the server's key can open. People see a photo through
// /evidence/[id], which first asks the database (as them) whether they may.

const BUCKET = 'evidence';
export const PHOTO_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
};
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const sha256Of = async (bytes: ArrayBuffer) => hex(await crypto.subtle.digest('SHA-256', bytes));

const base = () => `${env('SUPABASE_URL')}/storage/v1`;
const already = (status: number, text: string) => status === 409 || /already exists|duplicate/i.test(text);

interface Bucket {
  id: string;
  limit: number;
  types: Record<string, string>;
  what: string;
  public?: boolean;
}
const PHOTOS: Bucket = { id: BUCKET, limit: MAX_PHOTO_BYTES, types: PHOTO_TYPES, what: 'photo' };
// POS day-end reports as they came: the email's text or CSV, a PDF, or a photo of the printout.
export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const DOCUMENT_TYPES: Record<string, string> = {
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/pdf': 'pdf',
  [XLSX_TYPE]: 'xlsx',
  ...PHOTO_TYPES,
};
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const DOCUMENTS: Bucket = { id: 'documents', limit: MAX_DOCUMENT_BYTES, types: DOCUMENT_TYPES, what: 'file' };

const ready = new Map<string, Promise<void>>();
/** A bucket is made on first use, so a fresh local database needs no extra step. */
function ensureBucket(b: Bucket = PHOTOS): Promise<void> {
  let p = ready.get(b.id);
  if (!p) {
    p = (async () => {
      const body = JSON.stringify({
        id: b.id,
        name: b.id,
        public: b.public === true,
        file_size_limit: b.limit,
        allowed_mime_types: Object.keys(b.types),
      });
      const res = await fetch(`${base()}/bucket`, {
        method: 'POST',
        headers: { ...(await headers('service')), 'Content-Type': 'application/json' },
        body,
      });
      if (!res.ok && !already(res.status, await res.text())) {
        ready.delete(b.id);
        throw new Error(`Could not prepare ${b.what} storage (${res.status})`);
      }
      // A bucket made before a file type was added (spreadsheets for POS reports) takes the types it accepts now.
      if (!res.ok)
        await fetch(`${base()}/bucket/${b.id}`, {
          method: 'PUT',
          headers: { ...(await headers('service')), 'Content-Type': 'application/json' },
          body,
        });
    })();
    ready.set(b.id, p);
  }
  return p;
}

/**
 * Stores a photo under its own fingerprint, worked out here from the bytes received (never taken from the phone).
 * The same photo always lands at the same path, so sending it twice is harmless.
 */
export async function putEvidence(
  outletId: string,
  bytes: ArrayBuffer,
  mime: string,
): Promise<{ path: string; sha256: string; bytes: number }> {
  const ext = PHOTO_TYPES[mime];
  if (!ext) throw new Error('Send a JPEG, PNG, WebP or HEIC photo.');
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_PHOTO_BYTES)
    throw new Error('The photo is empty or larger than 8 MB.');
  const sha256 = await sha256Of(bytes);
  const path = `${outletId}/${sha256}.${ext}`;
  const upload = async () => {
    await ensureBucket(PHOTOS);
    const res = await fetch(`${base()}/object/${BUCKET}/${path}`, {
      method: 'POST',
      headers: { ...(await headers('service')), 'Content-Type': mime, 'x-upsert': 'false' },
      body: bytes,
    });
    return { status: res.status, ok: res.ok, text: res.ok ? '' : await res.text() };
  };
  let res = await upload();
  // A database reset (local development) drops the bucket while the server still remembers making it.
  if (!res.ok && /bucket not found/i.test(res.text)) {
    ready.delete(PHOTOS.id);
    res = await upload();
  }
  if (!res.ok && !already(res.status, res.text)) throw new Error(`The photo could not be stored (${res.status})`);
  return { path, sha256, bytes: bytes.byteLength };
}

export async function getEvidence(path: string): Promise<ArrayBuffer> {
  const res = await fetch(`${base()}/object/authenticated/${BUCKET}/${path}`, {
    headers: await headers('service'),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`The photo could not be read (${res.status})`);
  return res.arrayBuffer();
}

/** Stores a POS report file under its fingerprint, in its own private bucket. */
export async function putDocument(
  outletId: string,
  bytes: ArrayBuffer,
  mime: string,
): Promise<{ path: string; sha256: string; bytes: number; mime: string }> {
  const ext = DOCUMENT_TYPES[mime];
  if (!ext) throw new Error('Upload the report as a text, CSV or PDF file, or a photo.');
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_DOCUMENT_BYTES)
    throw new Error('The file is empty or larger than 5 MB.');
  const sha256 = await sha256Of(bytes);
  const path = `${outletId}/pos/${sha256}.${ext}`;
  const upload = async () => {
    await ensureBucket(DOCUMENTS);
    const res = await fetch(`${base()}/object/${DOCUMENTS.id}/${path}`, {
      method: 'POST',
      headers: { ...(await headers('service')), 'Content-Type': mime, 'x-upsert': 'false' },
      body: bytes,
    });
    return { status: res.status, ok: res.ok, text: res.ok ? '' : await res.text() };
  };
  let res = await upload();
  if (!res.ok && /bucket not found/i.test(res.text)) {
    ready.delete(DOCUMENTS.id);
    res = await upload();
  }
  if (!res.ok && !already(res.status, res.text)) throw new Error(`The file could not be stored (${res.status})`);
  return { path, sha256, bytes: bytes.byteLength, mime };
}

export async function getDocument(path: string): Promise<ArrayBuffer> {
  const res = await fetch(`${base()}/object/authenticated/${DOCUMENTS.id}/${path}`, {
    headers: await headers('service'),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`The file could not be read (${res.status})`);
  return res.arrayBuffer();
}

// Dish photos and each floor outlet's logo: a public bucket, because guests' phones load them straight from storage on
// the menu at their table. Only the server writes to it (with its key), after the owner's or GM's gate; same photo
// types and size cap as the private photos, each stored under its own fingerprint in the outlet's folder.
const MENU: Bucket = { id: 'menu', limit: MAX_PHOTO_BYTES, types: PHOTO_TYPES, what: 'menu photo', public: true };

/** Stores a dish photo or logo at `<outlet>/<sha256>.<ext>`, worked out here from the bytes received. Sending it twice is harmless. */
export async function putMenuPhoto(
  outletId: string,
  bytes: ArrayBuffer,
  mime: string,
): Promise<{ path: string; sha256: string; bytes: number }> {
  const ext = PHOTO_TYPES[mime];
  if (!ext) throw new Error('Send a JPEG, PNG, WebP or HEIC photo.');
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_PHOTO_BYTES)
    throw new Error('The photo is empty or larger than 8 MB.');
  const sha256 = await sha256Of(bytes);
  const path = `${outletId}/${sha256}.${ext}`;
  const upload = async () => {
    await ensureBucket(MENU);
    const res = await fetch(`${base()}/object/${MENU.id}/${path}`, {
      method: 'POST',
      headers: { ...(await headers('service')), 'Content-Type': mime, 'x-upsert': 'false' },
      body: bytes,
    });
    return { status: res.status, ok: res.ok, text: res.ok ? '' : await res.text() };
  };
  let res = await upload();
  if (!res.ok && /bucket not found/i.test(res.text)) {
    ready.delete(MENU.id);
    res = await upload();
  }
  if (!res.ok && !already(res.status, res.text)) throw new Error(`The photo could not be stored (${res.status})`);
  return { path, sha256, bytes: bytes.byteLength };
}

/** The public address of a menu photo or logo, for an <img> on a staff screen or a guest's phone. */
export const menuPhotoUrl = (path: string) =>
  `${base()}/object/public/${MENU.id}/${path.split('/').map(encodeURIComponent).join('/')}`;
