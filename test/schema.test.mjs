// Unit tests for bench/schema.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate } from '../bench/schema.mjs';

test('types: string, number, integer, boolean, null, array, object', () => {
  assert.deepEqual(validate('a', { type: 'string' }), []);
  assert.deepEqual(validate(1.5, { type: 'number' }), []);
  assert.deepEqual(validate(2, { type: 'integer' }), []);
  assert.equal(validate(1.5, { type: 'integer' }).length, 1);
  assert.equal(validate('20', { type: 'integer' }).length, 1);
  assert.deepEqual(validate(false, { type: 'boolean' }), []);
  assert.deepEqual(validate(null, { type: 'null' }), []);
  assert.deepEqual(validate([], { type: 'array' }), []);
  assert.equal(validate([], { type: 'object' }).length, 1);
  assert.equal(validate(null, { type: 'object' }).length, 1);
});

test('a list of types accepts any of them', () => {
  assert.deepEqual(validate(null, { type: ['string', 'null'] }), []);
  assert.deepEqual(validate('x', { type: ['string', 'null'] }), []);
  assert.match(validate(3, { type: ['string', 'null'] })[0], /expected string or null, got number/);
});

test('required and enum', () => {
  const schema = { type: 'object', properties: { mode: { type: 'string', enum: ['a', 'b'] } }, required: ['path', 'mode'] };
  assert.deepEqual(validate({ path: '.', mode: 'a' }, schema), []);
  assert.deepEqual(validate({ mode: 'c' }, schema), ['$.path: required', '$.mode: must be one of "a", "b"']);
});

test('nested properties and items are checked, unknown properties are allowed', () => {
  const schema = {
    type: 'object',
    properties: { todos: { type: 'array', items: { type: 'object', properties: { done: { type: 'boolean' } }, required: ['content'] } } },
  };
  assert.deepEqual(validate({ todos: [{ content: 'x', done: true }], extra: 1 }, schema), []);
  assert.deepEqual(validate({ todos: [{ done: 'yes' }] }, schema), ['$.todos[0].content: required', '$.todos[0].done: expected boolean, got string']);
});

test('a missing or empty schema accepts anything', () => {
  assert.deepEqual(validate({ a: 1 }, undefined), []);
  assert.deepEqual(validate('x', {}), []);
});
