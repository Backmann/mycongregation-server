import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NARROW_KEEPERS } from './narrow-keepers';

/**
 * Every narrow keeper of events is told, when refused, what HE keeps
 * (30 November 2026). assertKeeps has one refusal per single kind and one
 * for several; a keeper added to the list without its own refusal would be
 * told he keeps the general cleaning.
 */
describe('narrow keepers and their refusals', () => {
  const src = readFileSync(
    join(__dirname, 'special-events.service.ts'),
    'utf8',
  );
  const body = src.slice(src.indexOf('async assertKeeps('));
  const own: Record<string, string> = {
    general_cleaning: 'EVENT_GENERAL_CLEANING_ONLY',
    campaign: 'EVENT_CAMPAIGN_ONLY',
  };

  it('each kind on the list has its own refusal', () => {
    for (const { kind } of NARROW_KEEPERS) {
      expect([kind, own[kind]]).toEqual([kind, expect.any(String)]);
      expect(body).toContain(`'${own[kind]}'`);
    }
  });

  it('a person with several narrow rights is told all his kinds', () => {
    expect(body).toMatch(/kept\.length > 1[\s\S]*'EVENT_KINDS_ONLY'/);
  });
});
