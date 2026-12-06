import { ImageResponse } from 'next/og';
import { AppIconTile } from '../tile';

/** Home-screen icons for Android: 192 and 512 pixels, and a maskable one with room around the mark. */
export async function GET(req: Request, { params }: { params: Promise<{ size: string }> }) {
  const size = (await params).size === '192' ? 192 : 512;
  const maskable = new URL(req.url).searchParams.has('maskable');
  return new ImageResponse(<AppIconTile size={size} inset={maskable ? 0.18 : 0} />, { width: size, height: size });
}
