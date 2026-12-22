import assert from 'node:assert/strict'
import { test } from 'node:test'
import { logIn, serverUrl, type Config } from '../src/config.ts'

test('one server is one server, however you type it', () => {
  assert.equal(serverUrl('http://host:7788/'), 'http://host:7788')
  assert.equal(serverUrl('relay.example.com'), 'https://relay.example.com')
})

test('logging in elsewhere and back keeps your agents', () => {
  const c: Config = { agents: {} }, home = 'http://127.0.0.1:7788', work = 'https://relay.example.com'
  logIn(c, home, 'guja')
  c.agents.builder = { token: 'home', read: 3 }
  c.server = `${home}/` // saved by an older version
  logIn(c, home, 'guja')
  assert.equal(c.agents.builder.token, 'home')
  logIn(c, work, 'guja', 'key1')
  assert.deepEqual([c.agents, c.key], [{}, 'key1'])
  c.agents.builder = { token: 'work', read: 0 }
  logIn(c, home, 'guja')
  assert.deepEqual([c.agents.builder, c.key], [{ token: 'home', read: 3 }, undefined])
  logIn(c, work, 'nika', 'key2')
  assert.deepEqual(c.agents, {}, "someone else's agents stay theirs")
  logIn(c, work, 'guja', 'key3')
  assert.equal(c.agents.builder.token, 'work')
  assert.equal(c.key, 'key3')
})
