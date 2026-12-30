import { describe, expect, it } from 'vitest';
import { findMentions } from './index';

const people = [{ name: 'Lina Qureshi' }, { name: 'Ana' }, { name: 'Ana Maria' }, { name: 'Omar Farouk' }];

describe('findMentions', () => {
  it('finds full names with spaces, case-insensitively', () => {
    expect(findMentions('Thanks @lina qureshi, can you check?', people).map((p) => p.name)).toEqual(['Lina Qureshi']);
  });

  it('prefers the longest matching name', () => {
    expect(findMentions('@Ana Maria please look', people).map((p) => p.name)).toEqual(['Ana Maria']);
  });

  it('finds several people and ignores partial words', () => {
    expect(findMentions('@Omar Farouk and @Ana: see @Anabel too', people).map((p) => p.name).sort()).toEqual(['Ana', 'Omar Farouk']);
  });

  it('returns nothing without an @', () => {
    expect(findMentions('Lina Qureshi fixed it', people)).toEqual([]);
  });
});
