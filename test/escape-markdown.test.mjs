import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeMarkdownV2 } from '../dist/bot.js';

const B = String.fromCharCode(92); // backslash
const NL = String.fromCharCode(10); // newline
const T = '`'.repeat(3); // code-block fence

test('inline code escapes backslashes and keeps delimiters', () => {
  assert.equal(
    escapeMarkdownV2('Run `C:' + B + 'Users` now'),
    'Run `C:' + B + B + 'Users` now',
  );
});

test('code block escapes backslashes and backticks, keeps language tag', () => {
  const input = T + 'python' + NL + 'print(a' + B + 'nb) # `x`' + NL + T;
  const expected = T + 'python' + NL + 'print(a' + B + B + 'nb) # ' + B + '`x' + B + '`' + NL + T;
  assert.equal(escapeMarkdownV2(input), expected);
});

test('single-line code block escapes backslashes', () => {
  assert.equal(escapeMarkdownV2(T + 'a' + B + 'b' + T), T + 'a' + B + B + 'b' + T);
});

test('code content without backslashes or backticks is unchanged', () => {
  const input = 'use `a.b()` and' + NL + T + 'js' + NL + 'x = [1];' + NL + T;
  assert.equal(escapeMarkdownV2(input), input);
});

test('underscores inside snake_case identifiers are escaped, not italic', () => {
  assert.equal(
    escapeMarkdownV2('rename my_var and other_var'),
    'rename my' + B + '_var and other' + B + '_var',
  );
});

test('spaced asterisks in arithmetic are escaped, not italic', () => {
  assert.equal(
    escapeMarkdownV2('2 * 3 * 4 = 24'),
    '2 ' + B + '* 3 ' + B + '* 4 ' + B + '= 24',
  );
});

test('single _ and * emphasis at word boundaries still becomes italic', () => {
  assert.equal(escapeMarkdownV2('say *hi* and _there_ now'), 'say _hi_ and _there_ now');
});

test('plain link keeps its URL unchanged', () => {
  assert.equal(
    escapeMarkdownV2('See [Foo](https://example.com/a)'),
    'See [Foo](https://example.com/a)',
  );
});

test('link URL with balanced parentheses is kept whole and its ) escaped', () => {
  assert.equal(
    escapeMarkdownV2('See [Foo](https://en.wikipedia.org/wiki/Foo_(bar))'),
    'See [Foo](https://en.wikipedia.org/wiki/Foo_(bar' + B + '))',
  );
});

test('backslash in link URL is escaped', () => {
  assert.equal(
    escapeMarkdownV2('[x](https://example.com/a' + B + 'b)'),
    '[x](https://example.com/a' + B + B + 'b)',
  );
});
