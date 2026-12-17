// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// The Download Manager background in Node for tests: the real background scripts (download-background.js,
// adapted from HB 1.2.0) with a fake browser, the memory record store and simulated Fanatical pages in
// registered tabs. Requests reach the handlers through the message listener, exactly as the manager page
// sends them. Synthetic data only; no network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {settle, fakeDownloads} from './download-fixture.mjs';
import {fixture} from './download-fanatical-reference.mjs';
import {ACCOUNT, SOURCE, SEAM, DISARMED, page, reply, ordersFrom, savedState} from './download-fanatical-harness.mjs';

export const copy = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
export const EXT = 'a'.repeat(32), MANAGER = `chrome-extension://${EXT}/src/downloads.html`;
const FILES = ['download-store.js', 'download-paths.js', 'download-core.js', 'download-discovery.js', 'download-history.js', 'download-backup.js', 'download-fanatical.js', 'download-background.js'];
export const EBOOKS = fixture('observed-direct-ebooks.json'), COMICS = fixture('observed-comic-bundle.json'), ORDERS = [EBOOKS, COMICS];
export const LINK_HOST = 'dl.synthetic.invalid';
export const ORDERS_URL = 'https://www.fanatical.com/en/orders';
// Saved library records that are not Download Manager data: they must never change.
export const LIBRARY = {fanaticalProfileLabel: 'Synthetic profile', fanaticalImportSummary: {ordersScanned: 2}, fanaticalScannedOrderFingerprints: [], galacticLibraryExtensionId: 'b'.repeat(32), unrelated: 'retained'};

// A Fanatical page that serves the fixture orders and, for synthetic link tests, single-file links.
// orders: the order details the page serves (the two observed fixtures by default).
export function fanaticalPage(options = {}) {
  const served = options.orders ?? ORDERS;
  const files = new Map(served.flatMap(o => o.items.flatMap(i => [...(i.bundles ?? []).flatMap(b => b.games), i]).flatMap(p => (p.downloads ?? []).flatMap(d => d.files)).map(f => [f._id, f])));
  const orders = ordersFrom(served), links = [];
  return Object.assign(page({...options, respond: async (path, init) => {
    const m = /^\/api\/user\/download\/([0-9a-f]{24})\/([0-9a-f]{24})$/u.exec(path);
    if (m) { links.push(path); const f = files.get(m[2]); return f ? reply({signedGetUrl: `https://${LINK_HOST}/f/${encodeURIComponent(f.path)}?Expires=1&Signature=SYNTHETIC-SECRET`, key: f.path}) : reply({}, 404); }
    return options.respond ? options.respond(path, init) : orders(path);
  }}), {links});
}

// shared: { db, area, downloads, session } of an earlier instance (a restarted worker keeps them).
// replace: file -> [from, to] (negative controls run a deliberately weakened copy; each must apply once).
// orders: the orders saved in the library and served by the default tab.
// links: true admits the synthetic link host; false switches link requests off (a guarded preview);
// release: true runs the released link policy unchanged (the synthetic host is not admitted).
export async function background({orders = ORDERS, links = false, release = false, enabled = true, permission = true, state = savedState(orders), shared = null, tabs = null, replace = {}} = {}) {
  const sources = release ? {} : {'download-fanatical.js': SOURCE.replace(SEAM, links ? `const LINK_REQUESTS = Object.freeze({ enabled: true, hosts: Object.freeze(${JSON.stringify([LINK_HOST])}) });` : DISARMED)};
  for (const [file, [from, to]] of Object.entries(replace)) {
    const text = sources[file] ?? fs.readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
    assert.equal(text.split(from).length, 2, 'the negative control applies once: ' + from);
    sources[file] = text.replace(from, to);
  }
  assert.equal(SOURCE.split(SEAM).length, 2);
  const listeners = [], external = [], alarmListeners = [], changeListeners = [], permissionEvents = {added: [], removed: []}, requested = [];
  let stored = shared?.area ? null : {...copy(LIBRARY), ...copy(state), ...(enabled ? {fanaticalDownloadsExperimental: true} : {})};
  const area = shared?.area ?? {
    get: async d => d === null ? copy(stored) : typeof d === 'string' ? (d in stored ? {[d]: copy(stored[d])} : {}) : Array.isArray(d) ? Object.fromEntries(d.filter(k => k in stored).map(k => [k, copy(stored[k])])) : {...copy(d), ...Object.fromEntries(Object.keys(d).filter(k => k in stored).map(k => [k, copy(stored[k])]))},
    set: async patch => { const changes = Object.fromEntries(Object.entries(copy(patch)).map(([k, v]) => [k, {oldValue: copy(stored[k]), newValue: v}])); stored = {...stored, ...copy(patch)}; for (const l of area.changeListeners) l(changes, 'local'); },
    remove: async keys => { for (const k of [].concat(keys)) delete stored[k]; },
    changeListeners: [], get data() { return copy(stored); }
  };
  area.changeListeners.push((c, n) => { for (const l of changeListeners) l(c, n); });
  const session = shared?.session ?? (() => { let data = {}; return {get: async d => ({...d, ...copy(data)}), set: async v => { data = {...data, ...copy(v)}; }, remove: async k => { for (const key of [].concat(k)) delete data[key]; }, get data() { return copy(data); }}; })();
  const downloads = shared?.downloads ?? fakeDownloads({extensionId: EXT});
  const pages = tabs ?? {7: {url: ORDERS_URL, cookieStoreId: null, page: fanaticalPage({orders})}};
  let alarm = null, grant = permission;
  const event = list => ({addListener: f => list.push(f)});
  const executed = [];
  const chrome = {
    runtime: {id: EXT, getURL: p => `chrome-extension://${EXT}/` + p, getManifest: () => ({version: 'test'}), onMessage: event(listeners), onMessageExternal: event(external), sendMessage: async () => null},
    storage: {local: area, session, onChanged: event(changeListeners)},
    alarms: {get: async () => alarm, create: (name, options) => { alarm = {name, scheduledTime: options.when, ...options}; }, clear: async () => { alarm = null; }, onAlarm: event(alarmListeners)},
    permissions: {contains: async ({permissions}) => permissions.length === 1 && permissions[0] === 'downloads' && grant, request: async p => { requested.push(p); return false; },
      onAdded: event(permissionEvents.added), onRemoved: event(permissionEvents.removed)},
    tabs: {get: async id => { const t = pages[id]; if (!t) throw Error('No tab with id: ' + id); return {id, url: t.url, cookieStoreId: t.cookieStoreId ?? undefined, discarded: t.discarded === true, windowId: 1}; },
      update: async (id, o) => ({id, windowId: 1, ...o}), query: async () => { throw Error('The focused tab must never be queried.'); }, sendMessage: async () => { throw Error('no content-script requests'); }},
    windows: {update: async () => ({})},
    scripting: {executeScript: async ({target, world, func, args}) => { executed.push({tabId: target.tabId, frameIds: target.frameIds, world, fn: func.name}); return [{result: await pages[target.tabId].page.run(func, ...args)}]; }},
    downloads: {...downloads, onChanged: event([]), show: () => {}}
  };
  Object.defineProperty(chrome, 'downloads', {get: () => grant ? Object.assign(downloads, {onChanged: {addListener: () => {}}, show: () => {}}) : undefined});
  const context = vm.createContext({console, URL, TextEncoder, TextDecoder, FormData, AbortSignal, AbortController, Headers, Date, crypto: webcrypto, setTimeout, clearTimeout, structuredClone, chrome, navigator: {userAgent: 'Node'}});
  context.globalThis = context;
  for (const f of FILES) {
    vm.runInContext(sources[f] ?? fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8'), context, {filename: f});
    if (f === 'download-store.js') { const S = context.LibraryDownloadStore, db = shared?.db ?? S.memory(); context.LibraryDownloadStore = {...S, indexedDB: async () => db, clearBackupHandles: async () => {}}; context.testDb = db; }
  }
  const service = await context.FanaticalDownloadService.ready;
  const dispatch = (message, sender) => new Promise((resolve, reject) => {
    let handled = false;
    for (const l of listeners) {
      const r = l(message, sender, reply => { handled = true; reply.ok ? resolve(reply.result) : reject(Error(reply.error)); });
      if (r === true || handled) return;
    }
    if (!handled) resolve(undefined);
  });
  const request = (op, data = {}, sender = {id: EXT, url: MANAGER}) => dispatch({type: 'FAN_DL', op, ...data}, sender);
  const register = (tabId = 7, sender = {}) => { for (const l of listeners) l({type: 'FAN_DL_PROVIDER_READY'}, {id: EXT, url: pages[tabId].url, frameId: 0, tab: {id: tabId, url: pages[tabId].url, cookieStoreId: pages[tabId].cookieStoreId ?? undefined}, ...sender}, () => {}); };
  const b = {listeners, external, request, dispatch, register, executed, requested, pages, area, session, downloads, db: context.testDb, engine: service.engine, discovery: service.discovery, context,
    F: context.FanaticalDownloads, D: context.LibraryDownloads,
    get shared() { return {db: context.testDb, area, downloads, session}; },
    get alarm() { return alarm; }, fireAlarm() { const previous = alarm; alarm = null; for (const fn of alarmListeners) fn(previous ?? {name: 'fanatical-downloads'}); },
    async setPermission(value) { grant = value; for (const fn of permissionEvents[value ? 'added' : 'removed']) fn({permissions: ['downloads']}); await settle(); },
    async discovered() { for (let i = 0; i < 400 && (service.discovery.running || (await service.discovery.status(ACCOUNT))?.running); i++) await new Promise(r => setTimeout(r, 25)); await settle(); }
  };
  return b;
}

// Reads every saved purchase's order in the registered tab.
export async function checked(b) {
  b.register(); await settle();
  await b.request('discover', {mode: 'all', expectedAccount: ACCOUNT});
  await b.discovered();
}
