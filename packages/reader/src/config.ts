import Anthropic from '@anthropic-ai/sdk';

/** Why a reading couldn't be had. Every kind ends the same way for the person: they fill the fields in by hand. */
export class ReaderError extends Error {
  constructor(
    readonly kind: 'off' | 'misconfigured' | 'unavailable' | 'failed',
    message: string,
  ) {
    super(message);
  }
}

/** Reading is on only while a key is set. Without one, photos are still kept and people type the fields. */
export const readerEnabled = () => !!process.env.ANTHROPIC_API_KEY?.trim();

// Model ids live in config, as the design asks: Sonnet for photos, Haiku for short text.
export const visionModel = () => process.env.CLAUDE_VISION_MODEL?.trim() || 'claude-sonnet-5-5';
export const textModel = () => process.env.CLAUDE_TEXT_MODEL?.trim() || 'claude-haiku-5-5';
export function readEffort(): 'low' | 'medium' | 'high' {
  const e = process.env.CLAUDE_READ_EFFORT?.trim();
  return e === 'low' || e === 'high' ? e : 'medium';
}

let client: Anthropic | null = null;
export function readerClient(): Anthropic {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) throw new ReaderError('off', 'No Claude API key is set');
  return (client ??= new Anthropic({ apiKey, timeout: 45_000, maxRetries: 1 }));
}
