import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, isHigherThanAll } from './semver.mjs';

test('compare core and prerelease precedence', () => {
  assert.ok(compare('1.10.0', '1.9.9') > 0);
  assert.ok(compare('1.0.0-alpha', '1.0.0') < 0);
  assert.ok(compare('1.0.0-alpha.2', '1.0.0-alpha.10') < 0);
  assert.ok(compare('1.0.0-alpha.1', '1.0.0-alpha') > 0);
  assert.ok(compare('1.0.0-1', '1.0.0-a') < 0);
  assert.equal(compare('v1.2.3+b1', '1.2.3'), 0);
});

test('isHigherThanAll', () => {
  assert.equal(isHigherThanAll('1.2.0', []), true);
  assert.equal(isHigherThanAll('1.2.0', ['v1.1.9', 'v1.0.0']), true);
  assert.equal(isHigherThanAll('1.2.0', ['v1.3.0']), false);
  assert.equal(isHigherThanAll('1.2.0', ['v1.2.0']), false);
  assert.equal(isHigherThanAll('1.2.0', ['latest', 'v1.1.0']), true);
});
