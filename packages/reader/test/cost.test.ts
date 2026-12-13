import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { classifyCost } from '../src';

const fake = (respond: () => unknown) => ({ messages: { parse: async () => respond() } }) as unknown as Anthropic;

describe('Claude proposing a cost head', () => {
  it('takes the head it names, and nothing when it is unsure', async () => {
    expect(
      (
        await classifyCost(
          'generator diesel 4800 bank',
          fake(() => ({ model: 'm', stop_reason: 'end_turn', parsed_output: { head: '6100' } })),
        )
      ).head,
    ).toBe('6100');
    expect(
      (
        await classifyCost(
          'stuff 1000',
          fake(() => ({ model: 'm', stop_reason: 'end_turn', parsed_output: { head: 'unsure' } })),
        )
      ).head,
    ).toBeNull();
  });
  it('an outage is reported, so the person picks the head', async () => {
    await expect(
      classifyCost(
        'x',
        fake(() => {
          throw new Anthropic.APIConnectionError({ message: 'down' });
        }),
      ),
    ).rejects.toMatchObject({ kind: 'unavailable' });
  });
});
