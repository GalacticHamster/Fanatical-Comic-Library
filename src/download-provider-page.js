// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/* Download Manager registration for Fanatical tabs. While the manager is enabled, the top frame of a
   Fanatical page announces its tab, so the background may read orders there (download-fanatical.js).
   Sends no page data: the background identifies the tab, frame, page and container from the sender
   and checks the signed-in account itself before every request. */
(function () {
  'use strict';
  if (window.top !== window || globalThis.__fanaticalDownloadProviderPage) return;
  globalThis.__fanaticalDownloadProviderPage = true;
  const READY = 'FAN_DL_PROVIDER_READY', FLAG = 'fanaticalDownloadsExperimental';
  const announce = () => { try { chrome.runtime.sendMessage({ type: READY }).catch(() => {}); } catch { /* the extension was reloaded */ } };
  const check = () => chrome.storage.local.get({ [FLAG]: false }).then(v => { if (v[FLAG] === true) announce(); }).catch(() => {});
  check();
  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes[FLAG]?.newValue === true) announce(); });
  // A page restored from the back/forward cache may belong to a background that restarted since.
  addEventListener('pageshow', event => { if (event.persisted) check(); });
})();
