// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/* Fanatical adapter for download management: inventory, order reading, admission, file roles,
   account association and download-link requests, for the provider-neutral engine in
   download-core.js and download-discovery.js.

   Boundaries:
   - Purchases come only from Fanatical Library's saved library for the active saved account. A
     purchase is one bundle or one directly bought product of an order (purchaseId
     `<purchaseRef>:<parent product ID>`). The raw order ID needed for provider requests comes from
     the saved order navigation and is never written into download records.
   - Provider requests run in Fanatical's page (MAIN world) of a registered tab, where the session
     token stays. Page functions return allowlisted data and a one-way digest of the signed-in
     account; the background validates them again. A key field is only tested for presence.
   - Every request names its tab. The focused tab is never used. A tab is used only while it is a
     Fanatical page in the container it registered from, and only when its signed-in account is the
     account associated with the saved library.
   - The provider account is associated with a saved library only when a signed-in session reads an
     order whose ID, saved order reference and purchase membership all agree with that library. An
     association is never replaced by another account; only an explicit reset in the manager removes it.
   - A download link is accepted only on a host Fanatical was observed to sign links for
     (LINK_REQUESTS, established by live validation on 2026-12-17), over https with no port. A link on
     any other host fails as incompatible and holds the queue without a transfer. Turning LINK_REQUESTS
     off holds queued work as a guarded preview (validation-disarmed). The order-wide "download all"
     endpoint is never used. */
(function (global) {
  'use strict';
  const D = () => global.LibraryDownloads;
  const PROVIDER = 'fanatical', ROOT = 'Fanatical Library', ORIGIN = 'https://www.fanatical.com';
  // Release seam. Tests replace this exact line; release code keeps it. The host is the one Fanatical
  // signed every observed file link for (DigitalOcean Spaces, London, served through Cloudflare).
  const LINK_REQUESTS = Object.freeze({ enabled: true, hosts: Object.freeze(['fan-dl-lon.lon1.cdn.digitaloceanspaces.com']) });
  // Development test packages list their local synthetic file server here; release packages list none.
  const TEST_ORIGINS = Object.freeze([]);
  // The only page allowed to send Download Manager requests: the packaged manager page.
  const MANAGER_PAGE = 'src/downloads.html';
  // Messages from Fanatical tabs (registration) and the stages a provider request reports.
  const READY = 'FAN_DL_PROVIDER_READY', STAGES = new Set(['reading', 'signing']);

  const OBJECT_ID = /^[0-9a-f]{24}$/u, DIGEST = /^[0-9a-f]{64}$/u, MD5 = /^[0-9a-f]{32}$/u;
  const KEY = /^[A-Za-z0-9][A-Za-z0-9:._~-]{0,199}$/u;
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const text = (v, max = 300) => typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, max) : '';
  const fail = (code, extra = {}) => ({ ok: false, code, ...extra });
  const LIMITS = Object.freeze({ items: 500, products: 2000, downloads: 100, files: 100 });

  // ------------------------------------------------------------ content types and formats
  const CONTENT = Object.freeze({ comic: 'comic', book: 'book', audiobook: 'audiobook', audio: 'audio', video: 'video', software: 'software', game: 'game' });
  // Fanatical's order page shows comic-bundle products typed "book" as comics: display type first.
  const contentTypeOf = p => CONTENT[p.displayType] ?? CONTENT[p.type] ?? 'unknown';
  const MEDIA = /(?:^|[_\s.(\[-])(mp3|m4b|m4a|aac|flac|ogg|opus|wav)(?=[_\s.)\]-]|$)/giu;
  // The media format inside an audio archive, only when the file name names exactly one format.
  function archiveMediaFormat(name) {
    const found = new Set([...String(name).replace(/\.zip$/iu, '').matchAll(MEDIA)].map(m => m[1].toLowerCase()));
    return found.size === 1 ? [...found][0] : null;
  }

  // ------------------------------------------------------------ page functions
  // Serialized by chrome.scripting into Fanatical's page. Self-contained: no outer references.
  async function readOrderInPage(orderId, timeoutMs) {
    const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
    const clip = (v, max) => typeof v === 'string' ? v.slice(0, max) : null;
    const oid = v => typeof v === 'string' && /^[0-9a-f]{24}$/u.test(v) ? v : null;
    if (!oid(orderId)) return { ok: false, code: 'invalid-request' };
    let auth = null;
    try { auth = JSON.parse(localStorage.getItem('bsauth') || 'null'); } catch { auth = null; }
    const token = typeof auth?.token === 'string' ? auth.token : '';
    if (!token || auth?.authenticated === false) return { ok: false, code: 'signin' };
    const user = typeof auth.userId === 'string' && auth.userId ? auth.userId : typeof auth._id === 'string' ? auth._id : '';
    if (!user) return { ok: false, code: 'account-unavailable' };
    const account = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('fanatical-account:' + user)));
    const emailConfirmed = auth.email_confirmed === true ? true : auth.email_confirmed === false ? false : null;
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetch('/api/user/orders/' + orderId, { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal, headers: { accept: 'application/json', authorization: token } });
    } catch { clearTimeout(timer); return { ok: false, code: 'transient', account }; }
    if (response.status !== 200) {
      clearTimeout(timer);
      try { await response.body?.cancel(); } catch { /* nothing is read from an error reply */ }
      const after = response.headers?.get?.('retry-after'), seconds = /^\d{1,5}$/u.test(after ?? '') ? Number(after) : null;
      if (response.status === 401 || response.status === 403) return { ok: false, code: 'signin' };
      if (response.status === 429) return { ok: false, code: 'rate-limited', retryAfterMs: seconds === null ? null : seconds * 1000, account };
      if (response.status === 404) return { ok: false, code: 'not-found', account };
      if ([408, 500, 502, 503, 504].includes(response.status)) return { ok: false, code: 'transient', account };
      return { ok: false, code: 'incompatible', account };
    }
    let data;
    try { data = await response.json(); } catch { return { ok: false, code: controller.signal.aborted ? 'transient' : 'incompatible', account }; }
    finally { clearTimeout(timer); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, code: 'incompatible', account };
    let products = 0;
    const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    // A key's presence marks a key product; its value is never read.
    const keyProduct = p => has(p, 'key') || (p.noKeyDelivery !== true && Object.entries(p.drm && typeof p.drm === 'object' ? p.drm : {}).some(([k, v]) => v === true && k !== 'drm_free'));
    const file = f => f && typeof f === 'object' ? { id: oid(f._id), format: clip(f.format, 20), path: clip(f.path, 400), md5: clip(f.md5, 64), size: Number.isSafeInteger(f.size) ? f.size : null } : null;
    const entry = d => d && typeof d === 'object' ? { id: oid(d._id), name: clip(d.name, 120), group: d.is_group === true, sample: d.is_sample === true, files: (Array.isArray(d.files) ? d.files : []).slice(0, 100).map(file).filter(Boolean) } : null;
    const product = p => {
      if (!p || typeof p !== 'object' || ++products > 2000) return null;
      return { id: oid(p._id), name: clip(p.name, 300), type: clip(p.type, 32), displayType: clip(p.display_type, 32), status: clip(p.status, 32), keyProduct: keyProduct(p),
        downloads: Array.isArray(p.downloads) ? p.downloads.slice(0, 100).map(entry).filter(Boolean) : null };
    };
    const items = (Array.isArray(data.items) ? data.items : []).slice(0, 500).map(item => {
      if (!item || typeof item !== 'object') return null;
      const games = Array.isArray(item.bundles) && item.bundles.length ? item.bundles.flatMap(b => Array.isArray(b?.games) ? b.games : []) : null;
      // pickAndMix: the name of the pick-and-mix offer a directly bought product was chosen in.
      return { ...product(item), pickAndMix: games ? null : clip(item.pickAndMix, 120), products: games ? games.map(product).filter(Boolean) : null };
    }).filter(Boolean);
    return { ok: true, account, emailConfirmed, order: { id: oid(data._id), status: clip(data.status, 20), date: clip(data.date, 40), items } };
  }

  // One file's download link. Called only when LINK_REQUESTS allows it. Never the order-wide endpoint.
  // expected: the associated account digest. A tab signed in to another account sends no request.
  async function requestLinkInPage(orderId, fileId, expected, timeoutMs) {
    const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
    if (![orderId, fileId].every(v => typeof v === 'string' && /^[0-9a-f]{24}$/u.test(v))) return { ok: false, code: 'invalid-request' };
    if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/u.test(expected)) return { ok: false, code: 'invalid-request' };
    let auth = null;
    try { auth = JSON.parse(localStorage.getItem('bsauth') || 'null'); } catch { auth = null; }
    const token = typeof auth?.token === 'string' ? auth.token : '';
    if (!token || auth?.authenticated === false) return { ok: false, code: 'signin' };
    const user = typeof auth.userId === 'string' && auth.userId ? auth.userId : typeof auth._id === 'string' ? auth._id : '';
    if (!user) return { ok: false, code: 'account-unavailable' };
    const account = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('fanatical-account:' + user)));
    if (account !== expected) return { ok: false, code: 'account', account };
    if (auth.email_confirmed === false) return { ok: false, code: 'account-unavailable', reason: 'email-unverified', account };
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch('/api/user/download/' + orderId + '/' + fileId, { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal, headers: { accept: 'application/json', authorization: token } });
      if (response.status !== 200) {
        try { await response.body?.cancel(); } catch { /* nothing is read from an error reply */ }
        if (response.status === 401 || response.status === 403) return { ok: false, code: 'signin' };
        if (response.status === 429) return { ok: false, code: 'rate-limited', account };
        return { ok: false, code: [408, 500, 502, 503, 504].includes(response.status) ? 'transient' : 'incompatible', account };
      }
      const data = await response.json();
      const url = typeof data?.signedGetUrl === 'string' && data.signedGetUrl.length <= 4096 ? data.signedGetUrl : null;
      const key = typeof data?.key === 'string' && data.key.length <= 400 ? data.key : null;
      return url ? { ok: true, account, url, key } : { ok: false, code: 'incompatible', account };
    } catch { return { ok: false, code: controller.signal.aborted ? 'transient' : 'incompatible', account }; }
    finally { clearTimeout(timer); }
  }

  // ------------------------------------------------------------ background validation of page replies
  // A page's reply is rebuilt field by field: the page world is not trusted to keep its shape.
  const oidOrNull = v => typeof v === 'string' && OBJECT_ID.test(v) ? v : null;
  function validProduct(p) {
    if (!object(p)) return null;
    return { id: oidOrNull(p.id), name: text(p.name), type: text(p.type, 32), displayType: text(p.displayType, 32), status: text(p.status, 32), keyProduct: p.keyProduct === true,
      downloads: Array.isArray(p.downloads) ? p.downloads.slice(0, LIMITS.downloads).filter(object).map(d => ({
        id: oidOrNull(d.id), name: text(d.name, 120), group: d.group === true, sample: d.sample === true,
        files: (Array.isArray(d.files) ? d.files : []).slice(0, LIMITS.files).filter(object).map(f => ({
          id: oidOrNull(f.id), format: text(f.format, 20), path: typeof f.path === 'string' ? f.path.slice(0, 400) : '',
          md5: typeof f.md5 === 'string' ? f.md5.slice(0, 64) : null, size: Number.isSafeInteger(f.size) ? f.size : null }))
      })) : null };
  }
  function validOrderReply(r) {
    if (!object(r) || r.ok !== true || !DIGEST.test(r.account ?? '') || !object(r.order) || !Array.isArray(r.order.items)) return null;
    let products = 0;
    const items = r.order.items.slice(0, LIMITS.items).filter(object).map(item => {
      const p = validProduct(item), list = Array.isArray(item.products) ? item.products.filter(object).map(validProduct) : null;
      products += 1 + (list?.length ?? 0);
      return { ...p, pickAndMix: list ? '' : text(item.pickAndMix, 120), products: list };
    });
    if (products > LIMITS.products + LIMITS.items) return null;
    return { account: r.account, emailConfirmed: typeof r.emailConfirmed === 'boolean' ? r.emailConfirmed : null,
      order: { id: oidOrNull(r.order.id), status: text(r.order.status, 20), date: text(r.order.date, 40), items } };
  }

  // ------------------------------------------------------------ inventory
  // Purchases of the active saved account, from saved product records and their purchase origins.
  // fanaticalDownloadAccounts: saved account ID -> { digest, learnedAt, purchaseRef } (see storedAssociation).
  const ACCOUNTS_KEY = 'fanaticalDownloadAccounts';
  const STATE_KEYS = Object.freeze({ fanaticalAccountId: null, fanaticalLibraryItems: [], fanaticalOrderNavigation: {}, [ACCOUNTS_KEY]: {} });
  // scope: { account } names the provider account associated with the saved account (null until
  // learned). Files carry the digest they were admitted under (providerRef.account); sameScope
  // compares the two, so files of another or a reset association are never offered.
  const savedDigest = (state, accountId) => { const r = state?.[ACCOUNTS_KEY]?.[accountId]; return object(r) && DIGEST.test(r.digest ?? '') ? r.digest : null; };
  const sameScope = (a, b) => object(a) && object(b) && DIGEST.test(a.account ?? '') && a.account === b.account;
  // The pick-and-mix offer of a directly bought product's origin, and the offer's purchase key: a
  // deterministic name hash, so a purchase is the same offer of the same order in every browser.
  const offerOf = (origin, itemId) => origin?.bundle?.sourceItemId === itemId && typeof origin.pickAndMix === 'string' ? text(origin.pickAndMix, 120) : '';
  function offerId(name) {
    let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
    for (const ch of name) { const c = ch.codePointAt(0); a = Math.imul(a ^ c, 0x01000193) >>> 0; b = Math.imul(b ^ c, 0x5bd1e995) >>> 0; }
    return 'offer-' + a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
  }
  // Saved orders whose directly bought products have no recorded pick-and-mix offer: saved before offers
  // were recorded. The next Import new purchases reads them again (service-worker.js, the same rule);
  // until then their products are listed as purchases of their own.
  function offersPending(state) {
    const refs = new Set();
    for (const item of Array.isArray(state?.fanaticalLibraryItems) ? state.fanaticalLibraryItems : []) {
      if (item?.source !== 'fanatical' || !oidOrNull(item.sourceItemId)) continue;
      for (const o of Array.isArray(item.purchaseOrigins) ? item.purchaseOrigins : [])
        if (o?.bundle?.sourceItemId === item.sourceItemId && typeof o.pickAndMix !== 'string' && DIGEST.test(o.purchaseRef ?? '')) refs.add(o.purchaseRef);
    }
    return refs.size;
  }
  const formatsOf = v => Array.isArray(v) && v.some(f => typeof f === 'string' && f.trim());
  const keyOnly = item => (item.purchaseOrigins ?? []).some(o => typeof o?.keyStatus === 'string') && !formatsOf(item.formats) && !(item.purchaseOrigins ?? []).some(o => formatsOf(o?.formats));
  function inventory(state) {
    const accountId = typeof state?.fanaticalAccountId === 'string' && KEY.test(state.fanaticalAccountId) ? state.fanaticalAccountId : null;
    if (!accountId) return { accountId: null, scope: null, purchases: [] };
    const navigation = object(state.fanaticalOrderNavigation?.[accountId]) ? state.fanaticalOrderNavigation[accountId] : {};
    const purchases = new Map();
    for (const item of Array.isArray(state.fanaticalLibraryItems) ? state.fanaticalLibraryItems : []) {
      const itemId = oidOrNull(item?.sourceItemId);
      if (!itemId || item.source !== 'fanatical') continue;
      for (const origin of Array.isArray(item.purchaseOrigins) ? item.purchaseOrigins : []) {
        const ref = typeof origin?.purchaseRef === 'string' && DIGEST.test(origin.purchaseRef) ? origin.purchaseRef : null;
        const bundleId = oidOrNull(origin?.bundle?.sourceItemId);
        if (!ref || !bundleId) continue;
        // A product bought directly in a pick-and-mix offer belongs to the offer's purchase, as a bundle's
        // products belong to the bundle (offerOf); any other origin is its bundle or the product itself.
        const offer = offerOf(origin, itemId), parentId = offer ? offerId(offer) : bundleId;
        const purchaseId = ref + ':' + parentId;
        if (!purchases.has(purchaseId)) {
          const orderId = oidOrNull(navigation[ref]);
          // otherEntitlements: HB counts a purchase's key entitlements here, apart from its items. Key-only
          // products are counted here (keyOnly); other key products are counted in the order's record
          // (redeemElsewhere) once it is read. Either keeps such a bundle out of identical-bundle comparison.
          purchases.set(purchaseId, { purchaseId, purchaseRef: ref, parentId, ...(offer ? { offer } : {}), orderId, title: offer || text(origin.bundle.title) || text(item.title) || 'Untitled purchase',
            purchasedAt: typeof origin.purchaseDate === 'string' && Number.isFinite(Date.parse(origin.purchaseDate)) ? origin.purchaseDate : null, items: [], otherEntitlements: 0 });
        }
        const p = purchases.get(purchaseId);
        if (p.items.some(i => i.itemId === itemId)) continue;
        // A product the scan recorded as a key (key status) with no downloadable format is an entitlement
        // redeemed elsewhere, not a download, as Humble Library counts key entitlements apart from its items.
        if (keyOnly(item)) { p.otherEntitlements++; continue; }
        // classifiedBy 'user': the title's classification was corrected in Options (manualMediaType); it
        // decides the title's type here, as Humble Library's media overrides decide it in HB's manager.
        const manual = typeof item.manualMediaType === 'string' && Object.hasOwn(CONTENT, item.manualMediaType) && item.mediaType === item.manualMediaType;
        p.items.push({ itemId, title: text(item.title) || 'Untitled item', contentType: CONTENT[item.mediaType] ?? 'unknown', admitted: true, ...(manual ? { classifiedBy: 'user' } : {}) });
      }
    }
    return { accountId, scope: { account: savedDigest(state, accountId) },
      // By purchase name, as Humble Library's inventory: the manager's Purchase name sort relies on it.
      purchases: [...purchases.values()].filter(p => p.items.length).sort((a, b) => String(a.title ?? '').localeCompare(String(b.title ?? '')) || (a.purchaseId < b.purchaseId ? -1 : 1)) };
  }

  // ------------------------------------------------------------ account association
  // The provider account behind a saved library is learned once, from a signed-in session that could
  // read an order belonging to that library; afterwards any other account is refused.
  function associate({ saved = null, observed, ownsOrder }) {
    if (!DIGEST.test(observed ?? '')) return fail('account-unavailable');
    if (saved) return saved === observed ? { ok: true, digest: saved, learned: false } : fail('account');
    return ownsOrder === true ? { ok: true, digest: observed, learned: true } : fail('account-unavailable');
  }
  // The association kept in extension storage, apart from the saved library (never in its backups or
  // purchase sharing). set() never replaces an association with another account: it returns false.
  function storedAssociation(area) {
    const all = async () => { const v = (await area.get({ [ACCOUNTS_KEY]: {} }))[ACCOUNTS_KEY]; return object(v) ? v : {}; };
    let tail = Promise.resolve();
    const serial = work => { const run = tail.then(work); tail = run.catch(() => {}); return run; };
    return {
      get: async accountId => savedDigest({ [ACCOUNTS_KEY]: await all() }, accountId),
      set: (accountId, digest, purchaseRef = null) => serial(async () => {
        if (!KEY.test(accountId ?? '') || !DIGEST.test(digest ?? '')) return false;
        const saved = await all(), current = savedDigest({ [ACCOUNTS_KEY]: saved }, accountId);
        if (current) return current === digest;
        await area.set({ [ACCOUNTS_KEY]: { ...saved, [accountId]: { digest, learnedAt: new Date().toISOString(), purchaseRef: DIGEST.test(purchaseRef ?? '') ? purchaseRef : null } } });
        return true;
      }),
      remove: accountId => serial(async () => {
        const saved = await all();
        if (!Object.hasOwn(saved, accountId)) return false;
        const { [accountId]: _, ...rest } = saved;
        await area.set({ [ACCOUNTS_KEY]: rest });
        return true;
      })
    };
  }
  // The saved order reference is the SHA-256 of the order ID (order-importer.mjs).
  async function orderReference(orderId) {
    const bytes = await global.crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(orderId)));
    return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  // Whether an order read from Fanatical is the saved purchase: the exact order, its saved reference,
  // complete, and listing the purchase's parent product with every saved product of the purchase.
  async function orderAgreement(purchase, order) {
    if (order?.id !== purchase.orderId || order.status !== 'COMPLETE' || await orderReference(order.id) !== purchase.purchaseRef) return { order: false, members: false };
    const listed = listedOf(purchase, order);
    return { order: true, members: listed.length > 0 && purchase.items.every(i => listed.some(p => p.id === i.itemId)) };
  }

  // ------------------------------------------------------------ admission and file roles
  // record: { purchaseId, purchaseTitle, observedAt, accountId, items, files, redeemElsewhere, unparsed }
  // The products an order lists for a purchase: a bundle's products, a directly bought product itself,
  // or the directly bought products of a pick-and-mix offer.
  function listedOf(purchase, order) {
    if (purchase.offer) return order.items.filter(i => !Array.isArray(i.products) && i.pickAndMix === purchase.offer);
    const parent = order.items.find(i => i.id === purchase.parentId);
    return parent ? (Array.isArray(parent.products) ? parent.products : [parent]) : [];
  }
  function admit({ purchase, order, accountId, accountDigest, observedAt }) {
    const L = D(), files = [], items = [];
    const listed = listedOf(purchase, order);
    const byId = new Map(listed.filter(p => p.id).map(p => [p.id, p]));
    let redeemElsewhere = 0;
    for (const inv of purchase.items) {
      const p = byId.get(inv.itemId), problems = [];
      let resolution;
      if (!p) resolution = 'missing-at-provider';
      else if (p.status === 'refunded' || p.status === 'removed') resolution = 'not-accessible';
      else if (!p.downloads?.length) { resolution = 'no-direct-download'; if (p.keyProduct) redeemElsewhere++; }
      else resolution = 'verified';
      const produced = [];
      if (resolution === 'verified') {
        // A title corrected in Options keeps that type for its files; otherwise the order's type decides.
        const contentType = inv.classifiedBy === 'user' ? inv.contentType : contentTypeOf(p);
        for (const entry of p.downloads) {
          if (entry.sample) continue; // never offered by Fanatical
          if (!entry.id) { problems.push('invalid-download'); continue; }
          // is_group: the videos of a video product, the extras of a key product, otherwise an archive
          // that repackages the editions listed beside it.
          const role = p.keyProduct ? 'supplement' : entry.group ? (contentType === 'video' ? 'primary' : 'aggregate') : contentType === 'video' ? 'supplement' : 'primary';
          for (const f of entry.files) {
            const md5 = typeof f.md5 === 'string' && MD5.test(f.md5.toLowerCase()) ? f.md5.toLowerCase() : null;
            const last = f.path.split(/[\\/]/u).at(-1) ?? '';
            const fileName = md5 && last.toLowerCase().startsWith(md5 + '.') ? last.slice(md5.length + 1) : last;
            const extension = (/\.([a-z0-9]{1,12})$/iu.exec(fileName)?.[1] ?? '').toLowerCase();
            let format = /^[a-z0-9]{1,12}$/iu.test(f.format) ? f.format.toLowerCase() : extension || 'unknown';
            if (format === 'zip' && (contentType === 'audio' || contentType === 'audiobook')) format = archiveMediaFormat(fileName) ?? 'zip';
            if (!f.id || !fileName) { problems.push('invalid-file'); continue; }
            try {
              produced.push(L.normalizeFile({
                // A pick-and-mix product keeps the file identity it has as a product of its own.
                fileKey: `${PROVIDER}:${inv.itemId}:${L.hash([purchase.offer ? purchase.purchaseRef + ':' + inv.itemId : purchase.purchaseId, entry.id, f.id].join('|'))}`, provider: PROVIDER, accountId,
                purchaseId: purchase.purchaseId, purchaseTitle: purchase.title, itemId: inv.itemId, itemTitle: inv.title || p.name,
                contentType, format, label: entry.name || null, fileName,
                expectedSize: Number.isSafeInteger(f.size) && f.size >= 0 ? f.size : null, checksums: md5 ? { md5 } : {},
                supplemental: role === 'supplement', ...(role === 'aggregate' ? { aggregate: true } : {}), observedAt,
                // position: the file's place in Fanatical's order listing, so the manager lists files in that order.
                providerRef: { purchaseRef: purchase.purchaseRef, parentId: purchase.parentId, productId: inv.itemId, downloadId: entry.id, fileId: f.id, account: accountDigest, position: Math.max(0, listed.indexOf(p)) * 10000 + produced.length }
              }));
            } catch { problems.push('invalid-file'); }
          }
        }
        if (!produced.length) resolution = p.downloads.every(d => d.sample) ? 'no-direct-download' : 'unresolved';
      }
      files.push(...produced);
      items.push({ itemId: inv.itemId, title: inv.title, contentType: p ? contentTypeOf(p) : 'unknown', resolution, files: produced.length, problems: [...new Set(problems)].slice(0, 5) });
    }
    // Listed by Fanatical in this purchase but absent from the saved library: rescan before downloading.
    const known = new Set(purchase.items.map(i => i.itemId));
    for (const p of listed) if (p.id && !known.has(p.id) && p.downloads?.some(d => !d.sample)) items.push({ itemId: p.id, title: p.name, contentType: contentTypeOf(p), resolution: 'not-in-library', files: 0, problems: [] });
    return { purchaseId: purchase.purchaseId, purchaseTitle: purchase.title, observedAt, accountId, items, files, redeemElsewhere, unparsed: listed.filter(p => !p.id).length };
  }
  // A purchase that cannot be read yet: no provider request is made.
  const unresolvedRecord = (purchase, accountId, observedAt, problem) => ({ purchaseId: purchase.purchaseId, purchaseTitle: purchase.title, observedAt, accountId,
    items: purchase.items.map(i => ({ itemId: i.itemId, title: i.title, contentType: 'unknown', resolution: 'unresolved', files: 0, problems: [problem] })), files: [], redeemElsewhere: 0, unparsed: 0 });

  // ------------------------------------------------------------ tabs
  const fanaticalUrl = raw => { try { const u = new URL(raw); return u.origin === ORIGIN && !u.username && !u.password; } catch { return false; } };
  // A registration comes from Fanatical Library's own content script in the top frame of a Fanatical tab.
  function registrationOf(sender, extensionId) {
    if (sender?.id !== extensionId || sender?.frameId !== 0 || !Number.isInteger(sender?.tab?.id) || !fanaticalUrl(sender?.url) || (sender.tab.url !== undefined && !fanaticalUrl(sender.tab.url))) return null;
    return { tabId: sender.tab.id, cookieStoreId: typeof sender.tab.cookieStoreId === 'string' ? sender.tab.cookieStoreId : null };
  }
  // Runs page functions in registered tabs, paced, each tab checked before use. A tab signed out or
  // signed in to another account (another container or window) is skipped; the focused tab is never
  // consulted.
  function createRemote({ tabs, windows = null, scripting, session, spacingMs = 1000, timeoutMs = 20000, onStage = null, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
    const KEY_TABS = 'fanaticalDownloadProviderTabs';
    const list = async () => { try { return (await session.get({ [KEY_TABS]: [] }))[KEY_TABS].filter(t => Number.isInteger(t?.tabId)); } catch { return []; } };
    const save = async v => { try { await session.set({ [KEY_TABS]: v.slice(0, 5) }); } catch { /* registrations are re-sent by pages */ } };
    let gate = Promise.resolve(), last = -Infinity;
    const paced = work => { const run = gate.then(async () => { const wait = last + spacingMs - now(); if (wait > 0) await sleep(wait); last = now(); return work(); }); gate = run.catch(() => {}); return run; };
    async function usable(reg) {
      let tab;
      try { tab = await tabs.get(reg.tabId); } catch { return false; }
      return Boolean(tab && !tab.discarded && fanaticalUrl(tab.url) && (typeof tab.cookieStoreId === 'string' ? tab.cookieStoreId : null) === reg.cookieStoreId);
    }
    async function run(reg, func, args) {
      let timer;
      try {
        const result = await Promise.race([scripting.executeScript({ target: { tabId: reg.tabId, frameIds: [0] }, world: 'MAIN', func, args: [...args, timeoutMs] }),
          new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), timeoutMs + 5000); })]);
        return result === 'timeout' ? fail('transient') : result?.[0]?.result ?? fail('provider-unavailable');
      } catch { return null; } finally { clearTimeout(timer); }
    }
    return {
      async register(registration) {
        if (!registration) return false;
        await save([registration, ...(await list()).filter(t => t.tabId !== registration.tabId)]);
        return true;
      },
      async count() { let n = 0; for (const reg of await list()) if (await usable(reg)) n++; return n; },
      // Brings the first usable registered tab forward, for the manager's "open Fanatical" action.
      async focus() {
        for (const reg of await list()) {
          if (!await usable(reg) || !tabs.update) continue;
          let tab;
          try { tab = await tabs.update(reg.tabId, { active: true }); } catch { continue; }
          if (Number.isInteger(tab?.windowId)) await windows?.update?.(tab.windowId, { focused: true })?.catch?.(() => {});
          return true;
        }
        return false;
      },
      // expected: the associated account digest, or null when none is recorded yet.
      async call(func, args, expected) {
        let refused = null;
        for (const reg of await list()) {
          if (!await usable(reg)) { await save((await list()).filter(t => t.tabId !== reg.tabId)); continue; }
          try { onStage?.(func === requestLinkInPage ? 'signing' : 'reading'); } catch { /* progress is advisory */ }
          const reply = await paced(() => run(reg, func, args));
          if (!object(reply)) { await save((await list()).filter(t => t.tabId !== reg.tabId)); continue; }
          const otherAccount = expected && typeof reply.account === 'string' && reply.account !== expected;
          // Another account's order may read as not found (not verified live), so other tabs are asked.
          if (otherAccount || (reply.ok === false && ['signin', 'account', 'account-unavailable', 'not-found'].includes(reply.code) && reply.reason !== 'email-unverified')) {
            const r = otherAccount ? fail('account') : { ok: false, code: reply.code };
            if (!refused || refused.code === 'account-unavailable') refused = r;
            continue;
          }
          return { ...reply, tabId: reg.tabId };
        }
        return refused ?? fail('provider-unavailable');
      }
    };
  }

  // ------------------------------------------------------------ discovery reader
  // read(accountId, purchaseId) for download-discovery.js. Orders read for one purchase serve the
  // other purchases of the same order for cacheMs. association: { get(accountId), set(accountId, digest) }.
  function createReader({ state, association, remote, now = Date.now, cacheMs = 120000 }) {
    const cache = new Map();
    return async function read(accountId, purchaseId) {
      const inv = inventory(await state());
      if (!inv.accountId || inv.accountId !== accountId) return fail('account');
      const purchase = inv.purchases.find(p => p.purchaseId === purchaseId);
      const observedAt = new Date(now()).toISOString();
      if (!purchase) return fail('not-in-library');
      if (!purchase.orderId) return { ok: true, record: unresolvedRecord(purchase, accountId, observedAt, 'order-reference-missing') };
      const saved = await association.get(accountId);
      let entry = cache.get(purchase.orderId);
      if (!entry || now() - entry.at > cacheMs || entry.account !== saved && saved) {
        const reply = await remote.call(readOrderInPage, [purchase.orderId], saved ?? null);
        if (reply?.ok !== true) return fail(reply?.code ?? 'transient', Number.isFinite(reply?.retryAfterMs) ? { retryAfterMs: reply.retryAfterMs } : {});
        const valid = validOrderReply(reply);
        if (!valid) return fail('incompatible');
        entry = { at: now(), ...valid };
        cache.set(purchase.orderId, entry);
      }
      const agreement = await orderAgreement(purchase, entry.order);
      if (!agreement.order) return fail('order-mismatch');
      // The saved library may have changed while the order was read.
      const current = inventory(await state()), still = current.purchases.find(p => p.purchaseId === purchaseId);
      if (current.accountId !== accountId || still?.orderId !== purchase.orderId) return fail('account');
      // Only an order that agrees with the saved purchase in full can establish the association.
      if (!saved && DIGEST.test(entry.account ?? '') && !agreement.members) return fail('order-mismatch');
      const link = associate({ saved, observed: entry.account, ownsOrder: agreement.members });
      if (!link.ok) return link;
      if (link.learned && await association.set(accountId, link.digest, purchase.purchaseRef) !== true) return fail('account');
      return { ok: true, record: admit({ purchase, order: entry.order, accountId, accountDigest: link.digest, observedAt }) };
    };
  }

  // Files of one purchase in Fanatical's listing order (providerRef.position), then by key. HB's keys carry
  // Humble's order; Fanatical's keys are stable hashes, so the position is kept beside them.
  const listingOrder = (a, b) => (a?.providerRef?.position ?? 0) - (b?.providerRef?.position ?? 0) || (a.fileKey < b.fileKey ? -1 : a.fileKey > b.fileKey ? 1 : 0);

  // The saved library keeps comics as books (Fanatical Library's identity kind, shared with Galactic
  // Library). An order Fanatical returned names each product's own type, and the files read from it carry
  // that type: once observed, it decides the item's type for the manager's filters and folders. Without an
  // observation (an unread purchase, a game without files) the saved type stays. A title corrected in
  // Options (classifiedBy 'user') always keeps the corrected type.
  function observedPurchase(purchase, observed) {
    if (!object(purchase) || !Array.isArray(purchase.items) || !(observed instanceof Map) || !observed.size) return purchase;
    let changed = false;
    const items = purchase.items.map(i => {
      const type = observed.get(i.itemId);
      if (i.classifiedBy === 'user' || !Object.hasOwn(CONTENT, type ?? '') || type === i.contentType) return i;
      changed = true; return { ...i, contentType: type };
    });
    if (!changed) return purchase;
    return { ...purchase, items, ...(object(purchase.itemKinds) ? { itemKinds: items.reduce((o, i) => { o[i.contentType] = (o[i.contentType] ?? 0) + 1; return o; }, {}) } : {}) };
  }
  // The manager's view of a purchase after its order was read: products Fanatical lists without any
  // download are left out. Identities are unchanged.
  function presentedPurchase(purchase, record) {
    if (!object(purchase) || !Array.isArray(purchase.items) || !object(record) || !Array.isArray(record.items)) return purchase;
    const read = new Map(record.items.filter(object).map(i => [i.itemId, i]));
    const items = purchase.items.filter(i => { const r = read.get(i.itemId); return !(r?.resolution === 'no-direct-download' && !r.files && !r.keptFiles); });
    return items.length === purchase.items.length ? purchase : { ...purchase, items };
  }
  const observedTypesOfFiles = files => new Map((files ?? []).filter(f => !f?.supplemental && Object.hasOwn(CONTENT, f?.contentType ?? '')).map(f => [f.itemId, f.contentType]));
  const observedTypesOfRecord = record => new Map((record?.items ?? []).filter(i => i?.resolution === 'verified' && Object.hasOwn(CONTENT, i.contentType ?? '')).map(i => [i.itemId, i.contentType]));

  // ------------------------------------------------------------ download links
  function allowUrl(url) {
    if (url instanceof URL && TEST_ORIGINS.includes(url.origin) && !url.username && !url.password) return true;
    if (!(url instanceof URL) || url.protocol !== 'https:' || url.port !== '' || url.username || url.password) return false;
    return LINK_REQUESTS.hosts.some(h => url.hostname === h || url.hostname.endsWith('.' + h));
  }
  // Whether a signed link's object key ("uploads/<md5>.<name>") names the saved file. The saved name is
  // Fanatical's file name as admit() read it from the order (the md5 prefix removed) after the same
  // sanitizing every saved name gets (download-paths.js fileName), which collapses runs of spaces:
  // Fanatical leaves two spaces where it removed a character such as "&". The key is compared in that
  // same form.
  function keyNamesFile(key, file) {
    const name = file?.fileName;
    if (typeof key !== 'string' || typeof name !== 'string' || !name) return false;
    if (key === name || key.endsWith('.' + name)) return true;
    const last = key.split(/[\\/]/u).at(-1) ?? '', md5 = file.checksums?.md5;
    const raw = md5 && last.toLowerCase().startsWith(md5 + '.') ? last.slice(md5.length + 1) : last;
    const P = global.LibraryDownloadPaths;
    return Boolean(raw && P) && P.fileName(raw) === name;
  }
  // The only link request path: one file of one order.
  function linkPath(orderId, fileId) {
    if (!OBJECT_ID.test(orderId ?? '') || !OBJECT_ID.test(fileId ?? '')) throw Error('Invalid download link request.');
    return `/api/user/download/${orderId}/${fileId}`;
  }
  // The engine's provider. Re-checks the saved purchase, the order reference and the associated
  // account before asking the tab; accepts only a link for the requested file on an allowed host.
  function backgroundProvider({ state, association, remote }) {
    return {
      id: PROVIDER, allowUrl,
      async acquire(item) {
        // A guarded preview: the engine holds the work (download-core.js) without using its attempts.
        if (!LINK_REQUESTS.enabled) return fail('validation-disarmed');
        const ref = item?.file?.providerRef, inv = inventory(await state());
        if (!object(ref) || inv.accountId !== item.accountId) return fail('account');
        const purchase = inv.purchases.find(p => p.purchaseRef === ref.purchaseRef && p.parentId === ref.parentId)
          // Queued before its product's pick-and-mix offer was known: the offer's purchase holds it now.
          ?? inv.purchases.find(p => p.purchaseRef === ref.purchaseRef && p.offer && ref.parentId === ref.productId && p.items.some(i => i.itemId === ref.productId));
        if (!purchase?.items.some(i => i.itemId === ref.productId)) return fail('not-entitled');
        if (!purchase.orderId) return fail('order-reference-missing');
        const saved = await association.get(inv.accountId);
        if (!saved || saved !== ref.account) return fail('account');
        linkPath(purchase.orderId, ref.fileId);
        const reply = await remote.call(requestLinkInPage, [purchase.orderId, ref.fileId, saved], saved);
        if (reply?.ok !== true) return fail(reply?.code ?? 'transient', reply?.reason ? { reason: reply.reason } : {});
        if (reply.account !== saved) return fail('account');
        let url;
        try { url = new URL(reply.url); } catch { return fail('incompatible'); }
        if (!allowUrl(url)) return fail('incompatible');
        // The provider's object key names the file; a different file is never accepted. Only that file
        // is held: the link was refused, not Fanatical's replies in general.
        const key = typeof reply.key === 'string' ? reply.key : '';
        if (key && !keyNamesFile(key, item.file)) return fail('link-mismatch');
        return { ok: true, url: url.href };
      }
    };
  }

  global.FanaticalDownloads = Object.freeze({ PROVIDER, ROOT, ORIGIN, MANAGER_PAGE, READY, STAGES, STATE_KEYS, ACCOUNTS_KEY, LIMITS, LINK_REQUESTS, archiveMediaFormat, contentTypeOf, observedPurchase, presentedPurchase, offersPending, observedTypesOfFiles, observedTypesOfRecord, readOrderInPage, requestLinkInPage,
    validOrderReply, inventory, sameScope, listingOrder, associate, storedAssociation, orderReference, orderAgreement, admit, registrationOf, createRemote, createReader, allowUrl, keyNamesFile, linkPath, backgroundProvider });
})(globalThis);
