import { ImageResponse } from 'next/og';
import { AppIconTile } from './app-icon/tile';

export const size = { width: 180, height: 180 };
export const contentType = 'image/png';

/** The home-screen icon on an iPhone: the tile, full bleed (iOS rounds the corners itself). */
export default function AppleIcon() {
  return new ImageResponse(<AppIconTile size={180} />, size);
}
