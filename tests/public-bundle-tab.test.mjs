// Public bundle lookups run in the Fanatical tab whose content script asked for them, with a
// bounded request, never in whichever tab happens to have focus.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {prepareWorker, workerSourceURL} from './helpers/worker-runtime.mjs';

const purchaseModules = ['purchase-snapshot.js', 'purchase-transfer.js', 'purchase-sync.js', 'purchase-adapters.js'].map(file => fs.readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')).join('\n');
const runtime = await prepareWorker({url: workerSourceURL()});
const ID = 'a'.repeat(32), PATH = '/api/products-group/synthetic-bundle/en', BUNDLE = {_id: 'b1', name: 'Synthetic Bundle', bundles: []};

function worker({focused = {id: 3, url: 'https://mail.example/inbox'}, respond = async () => ({ok: true, status: 200, json: async () => BUNDLE}), pageTimers = {}, executeFails = false} = {}) {
  const listeners = [], executed = [], queried = [];
  const page = {URL, AbortController, setTimeout, clearTimeout, ...pageTimers, fetch: (url, init) => respond(url, init)};
  const chrome = {
    runtime: {id: ID, getURL: () => `chrome-extension://${ID}/`, onMessage: {addListener: fn => listeners.push(fn)}},
    tabs: {query: async q => { queried.push(q); return [focused]; }},
    storage: {local: {get: async defaults => ({...defaults, galacticPurchaseSharing: {version: 1, humble: false, fanatical: false}}), set: async () => {}, remove: async () => {}}},
    scripting: {executeScript: async ({target, world, func, args}) => {
      executed.push({tabId: target.tabId, world, args});
      if (executeFails) throw Error('No tab with id: ' + target.tabId);
      return [{result: await vm.runInNewContext(`(${func.toString()})`, page)(...args)}];
    }}
  };
  runtime.run({chrome}, {prelude: purchaseModules});
  const ask = (sender, path = PATH) => new Promise(resolve => {
    for (const fn of listeners) if (fn({type: 'FANATICAL_GET_PUBLIC_BUNDLE', path}, sender, resolve) === true) return;
  });
  return {ask, executed, queried};
}
const fromTab = (id, url = 'https://www.fanatical.com/en/bundle/synthetic-bundle', o = {}) => ({id: ID, url, frameId: 0, tab: {id, url}, ...o});

test('a bundle page in a background tab loads while a non-Fanatical tab has focus', async () => {
  const w = worker();
  const reply = await w.ask(fromTab(7));
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(reply.bundle, BUNDLE);
  assert.deepEqual(w.executed.map(e => [e.tabId, e.world]), [[7, 'MAIN']]);
  assert.deepEqual(w.queried, [], 'the focused tab is never looked up');
});

test('when another Fanatical tab has focus, the request still runs in the tab that asked', async () => {
  const w = worker({focused: {id: 4, url: 'https://www.fanatical.com/en/orders'}});
  assert.equal((await w.ask(fromTab(9))).ok, true);
  assert.deepEqual(w.executed.map(e => e.tabId), [9]);
});

test('requests from other extensions, frames or sites are refused before any page script runs', async () => {
  const w = worker();
  for (const sender of [fromTab(7, undefined, {id: 'b'.repeat(32)}), fromTab(7, undefined, {frameId: 2}), fromTab(7, 'https://evil.example/bundle'),
    {id: ID, url: 'https://www.fanatical.com/en/bundle/x', frameId: 0}, fromTab(7, undefined, {tab: {id: 7, url: 'https://evil.example/'}})]) {
    const reply = await w.ask(sender);
    assert.equal(reply.ok, false);
    assert.match(reply.error, /only for the Fanatical page that asks/u);
  }
  assert.equal((await w.ask(fromTab(7), '/api/user/orders')).error, 'Unsupported Fanatical bundle endpoint.');
  assert.deepEqual(w.executed, []);
});

test('the page request is bounded: a stalled reply ends with a timeout message, not the importer\'s', async () => {
  // The page's timer fires at once; the stalled fetch ends when its signal aborts.
  const w = worker({pageTimers: {setTimeout: fn => { queueMicrotask(fn); return 1; }, clearTimeout: () => {}},
    respond: (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(Error('aborted'), {name: 'AbortError'}))))});
  const reply = await w.ask(fromTab(7));
  assert.equal(reply.ok, false);
  assert.match(reply.error, /took too long/u);
  assert.equal(w.executed[0].args[1], 20000, 'a 20-second limit is passed to the page');
  assert.doesNotMatch(reply.error, /importing purchases/u);
});

test('HTTP failures, unreadable replies and closed tabs explain the bundle problem', async () => {
  for (const respond of [async () => ({ok: false, status: 503, body: {cancel: async () => {}}}), async () => ({ok: true, status: 200, json: async () => { throw SyntaxError('bad'); }}),
    async () => ({ok: true, status: 200, json: async () => 'not an object'}), async () => { throw TypeError('network'); }]) {
    const reply = await worker({respond}).ask(fromTab(7));
    assert.equal(reply.ok, false); assert.match(reply.error, /bundle details are unavailable/u);
  }
  const closed = await worker({executeFails: true}).ask(fromTab(7));
  assert.match(closed.error, /bundle details are unavailable/u);
});
