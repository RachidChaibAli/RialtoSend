import { describe, expect, it } from 'vitest';
import { buildAliasLink, parseAliasLink } from '../src/utils/aliasLink';

function parse(link: string): string | null {
  const { pathname, hash } = new URL(link);
  return parseAliasLink(pathname, hash);
}

describe('alias link', () => {
  it('builds a readable link that parses back to the alias', () => {
    const link = buildAliasLink('https://example.com', 'Red Strawberry#022331');
    expect(link).toBe('https://example.com/Red-Strawberry#022331');
    expect(parse(link)).toBe('Red Strawberry#022331');
  });

  it('accepts a space instead of the hyphen', () => {
    expect(parse('https://example.com/Red Strawberry#022331')).toBe('Red Strawberry#022331');
  });

  it.each([
    ['root', '/'],
    ['missing tag', '/Red-Strawberry'],
    ['short tag', '/Red-Strawberry#02233'],
    ['long tag', '/Red-Strawberry#0223311'],
    ['tag without a name', '/#022331'],
    ['single word', '/Red#022331'],
    ['extra path segment', '/x/Red-Strawberry#022331'],
    ['malformed escape', '/Red%Strawberry#022331'],
  ])('ignores a link with %s', (_name, path) => {
    expect(parse(`https://example.com${path}`)).toBeNull();
  });
});
