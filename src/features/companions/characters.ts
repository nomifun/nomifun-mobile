import type { CharacterId } from './types';

/** Current Desktop roster; retired character IDs resolve to the default on the host. */
export const BUILT_IN_CHARACTERS: CharacterId[] = ['mochi', 'bolt'];

export function characterOf(character: string | undefined): CharacterId {
  return character === 'bolt' || character === 'custom' ? character : 'mochi';
}
