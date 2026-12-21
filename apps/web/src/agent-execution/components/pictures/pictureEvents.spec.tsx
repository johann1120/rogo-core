import { expect, it } from 'vitest';
import { purposeEventView } from '../conversation/purposeEvents';
import './pictureEvents.registration';

it.each([
  'site.diagram',
  'site.comparison',
  'site.image',
  'site.mockup',
])('drops a malformed %s', (name) => {
  expect(purposeEventView('assist', name)?.fold({ fileId: 'invalid' })).toBeNull();
});
it('only offers stored pictures in Ask and ignores unknown names', () => {
  for (const name of ['site.image', 'site.mockup', 'site.activity'])
    expect(purposeEventView('target_chat', name)).toBeUndefined();
  expect(purposeEventView('assist', 'site.unknown')).toBeUndefined();
});
