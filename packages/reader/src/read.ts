import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { BILL_PROMPTS, BILL_SCHEMA_VERSION, BILL_SYSTEM, BillSchema, type BillFields } from './bill';
import { ReaderError, readEffort, readerClient, visionModel } from './config';

export type ReadOutcome = 'ok' | 'refused' | 'truncated' | 'invalid';
/** One reading, as stored: what came back, and exactly which model, prompt and schema produced it. */
export interface BillReading {
  outcome: ReadOutcome;
  fields: BillFields | null;
  model: string;
  promptVersion: string;
  schemaVersion: string;
  usage: { input_tokens: number; output_tokens: number };
}

export const READABLE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
type ReadableType = (typeof READABLE_TYPES)[number];
export const isReadable = (mime: string): mime is ReadableType => (READABLE_TYPES as readonly string[]).includes(mime);

/**
 * Reads one bill photo once. Read 1 and read 2 use different prompts. A refusal, a cut-off answer or one that doesn't
 * fit the schema still returns, marked, so it can be stored; a failed call throws a ReaderError. Either way the
 * person can carry on by hand.
 */
export async function readBill(
  image: { base64: string; mediaType: string },
  readNo: 1 | 2,
  client: Anthropic = readerClient(),
): Promise<BillReading> {
  if (!isReadable(image.mediaType)) throw new ReaderError('failed', `Claude can't read ${image.mediaType} photos`);
  const prompt = BILL_PROMPTS[readNo];
  const model = visionModel();
  try {
    const res = await client.beta.messages.parse({
      model,
      max_tokens: 8000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default', // if this model declines, the API retries on another, inside the same call
      system: BILL_SYSTEM,
      output_config: { format: betaZodOutputFormat(BillSchema), effort: readEffort() },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.base64 } },
            { type: 'text', text: prompt.text },
          ],
        },
      ],
    });
    const base = {
      model: res.model || model,
      promptVersion: prompt.version,
      schemaVersion: BILL_SCHEMA_VERSION,
      usage: { input_tokens: res.usage.input_tokens, output_tokens: res.usage.output_tokens },
    };
    if (res.stop_reason === 'refusal') return { ...base, outcome: 'refused', fields: null };
    if (res.stop_reason === 'max_tokens') return { ...base, outcome: 'truncated', fields: null };
    // Validate anyway: a schema-shaped answer can still carry values the schema can't express limits for.
    const parsed = BillSchema.safeParse(res.parsed_output);
    return parsed.success
      ? { ...base, outcome: 'ok', fields: parsed.data }
      : { ...base, outcome: 'invalid', fields: null };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
      throw new ReaderError('misconfigured', 'The Claude API key was refused');
    if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.APIConnectionError)
      throw new ReaderError('unavailable', 'Claude is busy or unreachable');
    if (e instanceof Anthropic.BadRequestError)
      throw new ReaderError('failed', `Claude couldn't take this photo: ${e.message}`);
    if (e instanceof Anthropic.APIError)
      throw new ReaderError('unavailable', `Claude answered ${e.status ?? 'with an error'}`);
    if (e instanceof Anthropic.AnthropicError) {
      return {
        outcome: 'invalid',
        fields: null,
        model,
        promptVersion: prompt.version,
        schemaVersion: BILL_SCHEMA_VERSION,
        usage: { input_tokens: 0, output_tokens: 0 },
      };
    }
    throw e;
  }
}
