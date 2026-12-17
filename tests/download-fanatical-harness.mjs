// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Test harness for the Fanatical download adapter: a simulated Fanatical page for its page functions,
// saved-library state built from fixtures, and fake browser tabs. Synthetic data only.
import vm from 'node:vm';
import fs from 'node:fs';
import {createHash, webcrypto} from 'node:crypto';
import {load} from './download-fixture.mjs';

export const ACCOUNT = '11111111-2222-4333-8444-555555555555';
export const USER = '5fa000000000000000000001', OTHER_USER = '5fb000000000000000000002';
export const digestOf = user => createHash('sha256').update('fanatical-account:' + user).digest('hex');
export const purchaseRef = orderId => createHash('sha256').update(String(orderId)).digest('hex');
export const SOURCE = fs.readFileSync(new URL('../src/download-fanatical.js', import.meta.url), 'utf8');
// The link host observed in live validation, and the release line that admits only it.
export const RELEASE_HOST = 'fan-dl-lon.lon1.cdn.digitaloceanspaces.com';
export const SEAM = `const LINK_REQUESTS = Object.freeze({ enabled: true, hosts: Object.freeze(['${RELEASE_HOST}']) });`;
export const DISARMED = 'const LINK_REQUESTS = Object.freeze({ enabled: false, hosts: Object.freeze([]) });';
const BASE = ['download-store.js', 'download-paths.js', 'download-core.js'];

// The adapter as released; with link requests switched off (disarmed); or with link requests
// admitting the given synthetic hosts for signing tests.
export function adapter({links = null, disarmed = false} = {}) {
  if (!links && !disarmed) return load([...BASE, 'download-fanatical.js']);
  if (SOURCE.split(SEAM).length !== 2) throw Error('The link-request seam must appear exactly once.');
  return load(BASE, {}, {'download-fanatical.js': SOURCE.replace(SEAM, disarmed ? DISARMED : `const LINK_REQUESTS = Object.freeze({ enabled: true, hosts: Object.freeze(${JSON.stringify(links)}) });`)});
}

// A Fanatical page: bsauth in localStorage, and fetch answered by respond(path, init).
export function page({user = USER, token = 'SECRET-SESSION-TOKEN', authenticated = true, emailConfirmed = true, respond, timers = {}} = {}) {
  const requests = [];
  const auth = token === null ? null : {token, authenticated, userId: user, email_confirmed: emailConfirmed, email: 'private@example.test'};
  const context = vm.createContext({URL, TextEncoder, AbortController, crypto: webcrypto, setTimeout, clearTimeout, ...timers, JSON, Object, Array, Number, Set, Map, Promise, Uint8Array,
    localStorage: {getItem: k => k === 'bsauth' && auth ? JSON.stringify(auth) : null},
    fetch: async (path, init) => { requests.push({path, init}); return respond(path, init); }});
  return {requests, run: (fn, ...args) => vm.runInContext(`(${fn.toString()})`, context)(...args)};
}
export const reply = (data, status = 200, headers = {}) => ({status, ok: status >= 200 && status < 300, headers: new Headers(headers), body: {cancel: async () => {}}, json: async () => structuredClone(data)});
// Serves order details from fixtures by order ID.
export const ordersFrom = orders => async path => {
  const order = orders.find(o => path === '/api/user/orders/' + o._id);
  return order ? reply(order) : reply({message: 'not found'}, 404);
};

// Saved FAN state in which every product of every fixture order is a saved purchase, with its order
// reference recorded for the active account.
export function savedState(orders, {accountId = ACCOUNT, navigation = true} = {}) {
  const items = new Map(), nav = {};
  for (const order of orders) {
    const ref = purchaseRef(order._id);
    if (navigation) nav[ref] = order._id;
    for (const item of order.items) {
      const products = Array.isArray(item.bundles) && item.bundles.length ? item.bundles.flatMap(b => b.games) : [item];
      for (const p of products) {
        const saved = items.get(p._id) ?? {source: 'fanatical', sourceItemId: p._id, title: p.name, purchaseOrigins: []};
        if (!saved.purchaseOrigins.some(o => o.purchaseRef === ref && o.bundle.sourceItemId === item._id))
          saved.purchaseOrigins.push({purchaseRef: ref, bundle: {sourceItemId: item._id, title: item.name}, purchaseDate: order.date, quantity: 1});
        items.set(p._id, saved);
      }
    }
  }
  return {fanaticalAccountId: accountId, fanaticalLibraryItems: [...items.values()], fanaticalOrderNavigation: {[accountId]: nav}};
}
export function memoryAssociation(initial = {}) {
  const saved = {...initial}, writes = [];
  // As storedAssociation: set never replaces another account's association.
  return {writes, saved, get: async id => saved[id] ?? null, set: async (id, digest) => { if (saved[id]) return saved[id] === digest; writes.push([id, digest]); saved[id] = digest; return true; }};
}
// A remote whose single tab is a simulated Fanatical page.
export function pageRemote(F, pg, {account = digestOf(USER)} = {}) {
  const calls = [];
  return {calls, async call(fn, args, expected) {
    calls.push({fn: fn.name, args, expected});
    const r = await pg.run(fn, ...args, 20000);
    if (expected && r?.account && r.account !== expected) return {ok: false, code: 'account'};
    return r;
  }};
}
// Fake browser tabs and scripting for createRemote. pages: tabId -> {url, cookieStoreId, discarded, page}.
export function browser(pages) {
  const executed = [], session = {data: {}};
  return {executed,
    session: {get: async d => ({...d, ...structuredClone(session.data)}), set: async v => { Object.assign(session.data, structuredClone(v)); }},
    tabs: {get: async id => { const t = pages[id]; if (!t) throw Error('No tab with id: ' + id); return {id, url: t.url, cookieStoreId: t.cookieStoreId, discarded: t.discarded === true}; },
      query: async () => { throw Error('The focused tab must never be queried.'); }},
    scripting: {executeScript: async ({target, world, func, args}) => {
      executed.push({tabId: target.tabId, frameIds: target.frameIds, world, fn: func.name});
      const t = pages[target.tabId];
      if (t.hang) return new Promise(() => {});
      return [{result: await t.page.run(func, ...args)}];
    }}};
}

// Files the production adapter admits for every purchase of one order (a fresh simulated page).
export async function adapterFiles(F, order) {
  const state = savedState([order]), pg = page({respond: ordersFrom([order])}), files = [];
  for (const purchase of F.inventory(state).purchases) {
    const valid = F.validOrderReply(await pg.run(F.readOrderInPage, order._id, 20000));
    files.push(...F.admit({purchase, order: valid.order, accountId: ACCOUNT, accountDigest: valid.account, observedAt: '2026-12-13T00:00:00.000Z'}).files);
  }
  return JSON.parse(JSON.stringify(files));
}
