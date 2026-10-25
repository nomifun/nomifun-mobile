import { expect, test } from 'bun:test';
import { BUILT_IN_CHARACTERS, characterOf } from './characters';

test('creation offers the two current Desktop characters and renders host-normalized retired IDs consistently', () => {
  expect(BUILT_IN_CHARACTERS).toEqual(['mochi', 'bolt']);
  expect(characterOf('bolt')).toBe('bolt');
  expect(characterOf('custom')).toBe('custom');
  expect(characterOf('ink')).toBe('mochi');
  expect(characterOf(undefined)).toBe('mochi');
});
