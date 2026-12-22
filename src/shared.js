// BEGIN SHARED MATCHING POLICY
(function installLibraryMatchingPolicy(global) {
  'use strict';
  const POLICY_VERSION = '2026-12-19.1';
  const NORMALIZER_VERSION = 2;
  const roman = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
  const TRADEMARK_SYMBOLS = /[\u2122\u2120\u00ae\u00a9]/gu;
  const SURNAME_PARTICLES = new Set(['le', 'la', 'de', 'del', 'della', 'di', 'da', 'du', 'des', 'dos', 'das', 'van', 'von', 'der', 'den', 'ten', 'ter', 'ibn', 'bin', 'binti', 'al', 'el', 'mc', 'mac', 'st', 'san', 'santa']);
  // Comic is a presentation category for books, never an identity assertion.
  const identityKind = kind => kind === 'comic' ? 'book' : kind;
  function presentationTitle(value, kind = 'book') {
    kind = identityKind(kind);
    // Strip trademark/service-mark/registered/copyright symbols before NFKC so ™/℠ do not expand to TM/SM.
    let title = String(value ?? '').replace(TRADEMARK_SYMBOLS, ' ').normalize('NFKC').toLowerCase().trim();
    if (kind === 'book') {
      const format = /\s+(?:\(digital\)|(?:[\[(]\s*)?(?:pdf|cbz|cbr|epub|mobi|kindle|tp|tpb|hc|hardcover|paperback|trade paperback|digital edition)(?:\s*[\])])?)\s*$/iu;
      while (format.test(title)) title = title.replace(format, '').trim();
      // A format token before a labeled volume is store presentation, not a subtitle.
      title = title.replace(/\s+tpb?\s+(?=vol(?:ume)?\.?\s+\d+\b)/gu, ' ');
    }
    title = title.replace(/&/gu, ' and ').replace(/\bvolume\b|\bvol\.?\b/giu, ' vol ')
      .replace(/['\u2018\u2019\u0060]/gu, '')
      .replace(/\d+(?:[.\-\u2013\u2014]\d+)+|[^\p{L}\p{N}\p{M}+#/]+/gu,
        part => /^\d/u.test(part) ? part.replace(/[\u2013\u2014]/gu, '-') : ' ')
      .replace(/\b(vol|issue)\s+(i|ii|iii|iv|v|vi|vii|viii|ix|x)\b/gu, (_match, unit, number) => unit + ' ' + roman[number])
      .replace(/\s+/gu, ' ').trim();
    // Limit zero padding to explicitly labeled whole book volumes.
    if (kind === 'book') {
      title = title.replace(/\bvol\s+0+(\d+)(?=\s|$)/gu, 'vol $1');
      // Only a leading article in a distinctive, explicitly numbered series is
      // presentation-equivalent. Short/generic and unnumbered works stay literal.
      const numbered = /^(?:the|a|an) (.+?) vol \d+(?= |$)/u.exec(title);
      if (numbered) {
        const generic = new Set(['the','a','an','and','of','in','to','for','with','book','books','guide','manual','introduction','collection','complete','edition','story','stories']);
        const words = new Set(numbered[1].split(' ').filter(word => /^\p{L}{3,}$/u.test(word) && !generic.has(word)));
        if (words.size >= 2 || [...words].some(word => word.length >= 8)) title = title.replace(/^(?:the|a|an) /u, '');
      }
    }
    return title;
  }
  function ownershipTitleKeys(title, kind = 'book') {
    kind = identityKind(kind);
    const keys = [presentationTitle(title, kind)];
    if (kind === 'book' && /\s*\(plus extra content\)\s*$/iu.test(title)) {
      keys.push(presentationTitle(String(title).replace(/\s*\(plus extra content\)\s*$/iu, ''), kind));
    }
    return [...new Set(keys.filter(Boolean))];
  }
  function fullTitleMatches(offered, stored, kind = 'book') {
    const key = presentationTitle(offered, kind);
    return Boolean(key && ownershipTitleKeys(stored, kind).includes(key));
  }
  // A bounded game-only barrier, not numeral normalization or identity proof.
  function gameInstallmentConflict(left, right, kind = 'book') {
    if (kind !== 'game') return false;
    const parts = value => {
      // A subtitle/known edition can qualify an installment, but never erase it.
      let title = presentationTitle(String(value ?? '').split(/:\s+/u)[0], 'game');
      const qualifier = /\s+(?:(?:digital deluxe|deluxe|gold|platinum|ultimate|standard|premium|definitive|legendary|anniversary|collectors?|enhanced|game of the year)(?: edition)?|complete edition|remastered|remake|goty|demo|trial|preview|sample|excerpt)$/u;
      while (qualifier.test(title)) title = title.replace(qualifier, '');
      const match = /^(.*?) ([1-9]\d?|(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3}))$/u.exec(title);
      const base = match ? match[1] : title;
      // Leave years, decimals, model identifiers and explicitly labeled units
      // to their existing rules. Do not reinterpret arbitrary title numbers.
      if (!/^\p{L}+(?: \p{L}+)*$/u.test(base)
        || /\b(?:vol|volume|book|issue|part|chapter|episode|edition|version|revision|model|type|mark|mk|season)\b/u.test(base)
        || (base.split(' ').length < 2 && base.length < 5)) return null;
      const token = match?.[2];
      const number = !token ? null : /^\d+$/u.test(token) ? Number(token)
        : [...token].reduce((total, digit, index) => total + (roman[digit] < (roman[token[index + 1]] ?? 0) ? -roman[digit] : roman[digit]), 0);
      return {base, number};
    };
    const a = parts(left), b = parts(right);
    return Boolean(a && b && a.base === b.base && a.number !== b.number);
  }
  function relatedPresentationReason(left, right, kind = 'book') {
    const a = presentationTitle(left, kind), b = presentationTitle(right, kind);
    if (!a || !b || a === b) return '';
    const articles = value => value.replace(/\b(?:the|a|an)\b/gu, ' ').replace(/\s+/gu, ' ').trim();
    if (articles(a) && articles(a) === articles(b)) return 'The titles differ by an article; compare the library title.';
    const accents = value => value.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').normalize('NFC');
    if (accents(a) === accents(b)) return 'The titles differ in accents; identity needs review.';
    const numbering = value => value.replace(/(?<=\d)[.\-/](?=\d)/gu, ' ');
    if (numbering(a) === numbering(b)) return 'Numbering punctuation differs; review the library item.';
    const numerals = value => value.replace(/\b(i|ii|iii|iv|v|vi|vii|viii|ix|x)\b/gu, word => roman[word]);
    if (numerals(a) === numerals(b)) return 'The titles differ in general Roman numeral wording; identity needs review.';
    return '';
  }
  function relatedTitleKeys(value, kind = 'book') {
    const title = presentationTitle(value, kind);
    return [...new Set([
      title.replace(/\b(?:the|a|an)\b/gu, ' ').replace(/\s+/gu, ' ').trim(),
      title.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').normalize('NFC'),
      title.replace(/(?<=\d)[.\-/](?=\d)/gu, ' '),
      title.replace(/\b(i|ii|iii|iv|v|vi|vii|viii|ix|x)\b/gu, word => roman[word])
    ].filter(Boolean))].map(key => 'presentation:' + key);
  }
  // Peel a balanced trailing catalog qualifier without truncating nested runs.
  // Discovery only; exact titles and original metadata remain untouched.
  function trailingTitleQualifier(value) {
    const title = String(value ?? '').trim();
    if (!title.endsWith(')')) return {base:title, qualifier:''};
    let depth = 0;
    for (let i = title.length - 1; i >= 0; i--) {
      if (title[i] === ')') depth++;
      if (title[i] === '(' && --depth === 0) {
        if (i > 0) return {base:title.slice(0,i).trim(), qualifier:title.slice(i+1,-1)};
        break;
      }
    }
    return {base:title, qualifier:''};
  }
  // Discovery only: these parts never supply exact-title or edition identity.
  // Prefer explicit structure/semantic markers to a list of accepted titles.
  function revisionTitleParts(value, kind = 'book') {
    kind = identityKind(kind);
    const title = String(value ?? '').replace(TRADEMARK_SYMBOLS, ' ').normalize('NFKC').replace(/\s+/gu, ' ').trim();
    const result = (base, qualifier = '') => ({base, qualifier});
    if (!['book', 'audiobook', 'software'].includes(kind)) return result(title);
    if (kind === 'software') {
      // Discovery only: retain all version/year/tier wording in exact titles.
      // Strip only explicit suffix labels, not arbitrary numbers or title words.
      const suffix = /\s+(?:[,;:\-\u2013\u2014]\s*)?((?:v(?:ersion)?\.?\s*\d+(?:\.\d+){0,3}|(?:19|20)\d{2}|(?:standard|pro(?:fessional)?|enterprise|community|studio|ultimate|personal|commercial|lite|elements|suite|premium|platinum|gold|deluxe)(?:\s+edition)?))\s*$/iu;
      let base=title, qualifier='',found;
      while ((found=suffix.exec(base)) && found.index>0) { qualifier=(found[1]+' '+qualifier).trim();base=base.slice(0,found.index).trim(); }
      if (qualifier) return result(base,qualifier);
    }
    // A series/run qualifier may follow an edition qualifier. Retain the
    // complete story title rather than treating everything after its colon as
    // an edition label.
    const catalog = trailingTitleQualifier(title);
    if (kind !== 'software' && catalog.qualifier && !/\b(?:edition|revision|version|format)\b/iu.test(catalog.qualifier)) {
      const inner = revisionTitleParts(catalog.base, kind);
      if (inner.qualifier) return result(inner.base, inner.qualifier + ' (' + catalog.qualifier + ')');
    }
    const marker = /\b(?:edition|ed\.?|revision|rev\.?|revised|updated|expanded|annotated|abridged|unabridged|version|release|printing|print|reprint|format|paperback|hardcover|hardback|softcover|ebook|e-book|digital|pdf|epub|mobi|cbz|cbr)\b|\b\d+e\b|\bv\d+(?:\.\d+)*\b/iu;
    // Delimiters identify the base even when an edition description is new.
    const bracket = /^(.*?)\s*[([]([^()[\]]+)[)\]]\s*$/u.exec(title);
    if (bracket?.[1]?.trim() && marker.test(bracket[2])) return result(bracket[1].trim(), bracket[2]);
    const structured = (kind === 'software'
      ? /^(.*?)\s*(?:[,;:]\s*|\s+[\-\u2013\u2014]\s+)(.+)$/u
      : /^(.*)\s*(?:[,;:]\s*|\s+[\-\u2013\u2014]\s+)(.+)$/u).exec(title);
    if (kind === 'software' && structured?.[1]?.trim() && marker.test(structured[2])) return result(structured[1].trim(), structured[2]);
    // Recognize undelimited edition suffixes before treating a story subtitle
    // as an arbitrary revision descriptor. Never consume unlabeled numbers.
    const editionTail = /\s+((?:(?:new|deluxe|revised|updated|expanded|annotated|anniversary|\d+(?:st|nd|rd|th))\s+)+(?:edition|ed\.?))\s*$/iu.exec(title);
    if (kind !== 'software' && editionTail) return result(title.slice(0,editionTail.index).trim().replace(/(?:[,;:]|\s+[-\u2013\u2014])$/u,'').trim(),editionTail[1]);
    // Numeric shorthand and bare revision/access/format labels.
    const tail = /\s+((?:(?:edition|ed\.?|revision|rev\.?|version|release|printing)\s+\d+(?:\.\d+)*|\d+e|v(?:ersion)?\.?\s*\d+(?:\.\d+)*|(?:revised|updated|expanded|annotated)(?:\s*(?:and|&)\s*(?:revised|updated|expanded|annotated))*(?:\s+(?:edition|ed\.?|version))?|(?:abridged|unabridged|paperback|hardcover|hardback|softcover|ebook|e-book|digital|pdf|epub|mobi|cbz|cbr)))\s*$/iu.exec(title);
    if (tail) return result(title.slice(0, tail.index).trim(), tail[1]);
    // English ordinals are compositional: twenty-first, one hundred and first,
    // eleventh and hundredth use the same rule; numeric ordinals are unbounded.
    const ordinal = '(?:first|second|third|(?:four|fif|six|seven|eigh|nin|ten|eleven|twelf|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|hundred|thousand|million|billion)th|(?:twent|thirt|fort|fift|sixt|sevent|eight|ninet)ieth)';
    const tens = '(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)';
    const compound = '(?:(?:one|two|three|four|five|six|seven|eight|nine) (?:hundred|thousand|million|billion)(?: and)? )?(?:'+tens+'[- ])?'+ordinal;
    const ordinalTail = new RegExp('\\s+('+compound+'|\\d+(?:st|nd|rd|th)?)$', 'iu');
    const ending = /\s+(?:(?:revised|updated|expanded|annotated|anniversary)\s+)*(?:edition|ed\.?|revision|version|printing)\s*$/iu.exec(title);
    if (ending) {
      const prefix = title.slice(0, ending.index).trim();
      const number = ordinalTail.exec(prefix);
      if (number) return result(prefix.slice(0, number.index).trim(), title.slice(number.index).trim());
    }
    if (kind !== 'software' && structured?.[1]?.trim() && marker.test(structured[2])) return result(structured[1].trim(), structured[2]);
    return result(title);
  }
  function revisionWordingConflict(left, right, kind = 'book') {
    kind = identityKind(kind);
    if (!['book', 'audiobook', 'software'].includes(kind)) return false;
    const a = revisionTitleParts(left, kind), b = revisionTitleParts(right, kind);
    const revision = /\b(?:edition|ed\.?|revision|rev\.?|revised|updated|expanded|annotated|abridged|unabridged|version|release|printing|reprint)\b|\b\d+e\b|\bv\d+(?:\.\d+)*\b/iu;
    const titles = [presentationTitle(left, kind), presentationTitle(right, kind)];
    // Pairwise fallback: an unfamiliar trailing descriptor can still warn
    // when it explicitly labels a revision of the complete shorter title.
    for (const [base, longer] of [titles, [...titles].reverse()]) {
      if (base.replace(/\s/gu, '').length >= (kind === 'software' ? 8 : 4)
        && longer.startsWith(base+' ') && revision.test(longer.slice(base.length+1))) return true;
    }
    return Boolean((revision.test(a.qualifier) || revision.test(b.qualifier) || kind === 'software' && (a.qualifier || b.qualifier))
      && presentationTitle(a.base, kind).replace(/\s/gu, '').length >= (kind === 'software' ? 8 : 4)
      && presentationTitle(a.base, kind) === presentationTitle(b.base, kind)
      && presentationTitle(a.qualifier, kind) !== presentationTitle(b.qualifier, kind));
  }
  // Review-only packaging relationship: retain the complete story and its
  // franchise/scope; strip a bounded leading collection label only here.
  // These keys must never be used for Exact identity or ownership.
  function collectionTitleParts(value, kind = 'book') {
    kind = identityKind(kind);
    if (!['book', 'audiobook'].includes(kind)) return null;
    let title = revisionTitleParts(value,kind).base;
    const catalog = trailingTitleQualifier(title);
    if (catalog.qualifier) title = catalog.base;
    const colon = title.indexOf(':');
    const scope = colon < 0 ? '' : presentationTitle(title.slice(0,colon),kind);
    const story = colon < 0 ? title : title.slice(colon+1).trim();
    const label = /^(?:the\s+)?(?:complete|collected|expanded|deluxe|omnibus)(?:\s+edition(?:\s+of)?)?\s+/iu.exec(story);
    return {scope,story:presentationTitle(label ? story.slice(label[0].length) : story,kind),collection:label?.[0].trim()??''};
  }
  function collectionTitleRelation(left, right, kind = 'book') {
    const a=collectionTitleParts(left,kind),b=collectionTitleParts(right,kind);
    if (!a || !b || !(a.collection || b.collection) || a.scope!==b.scope || a.story!==b.story) return '';
    const generic=new Set(['the','a','an','and','of','in','to','for','with','book','books','guide','complete','collection','collected','introduction','manual','edition','deluxe','omnibus','expanded']);
    if (!a.story.split(' ').some(word=>word.length>=4 && /\p{L}/u.test(word) && !generic.has(word))) return '';
    return 'Related collection title; edition and included contents need review.';
  }
  // Review-only collection structure. Never used for full-title identity.
  function numberedCollectionRelation(left, right, kind = 'book') {
    kind = identityKind(kind);
    if (!['book', 'audiobook'].includes(kind)) return null;
    const parts = value => {
      let title = String(value ?? '').normalize('NFKC').trim();
      const format = /\s+(?:[\[(]\s*)?(?:digital|digital edition|tp|tpb|hc|paperback|hardcover|trade paperback|pdf|epub|cbz|cbr)(?:\s*[\])])?\s*$/iu;
      while (format.test(title)) title = title.replace(format, '').trim();
      const match = /^(.*?)\b(?:vol(?:ume)?\.?|book)\s*(\d+(?:\.\d+)?)(?=$|\s|:)/iu.exec(title);
      if (!match) return { series: presentationTitle(title, kind), unit: '', subtitle: '', run: '' };
      const tail = title.slice(match[0].length).trim();
      // Do not reinterpret ranges, unlabeled prose, or multiple units.
      if (tail && !tail.startsWith(':')) return null;
      const run = /\((\d{4}(?:\s*[-\u2013\u2014]\s*\d{4})?)\)/u.exec(match[1]);
      let series = match[1].replace(/\(\d{4}(?:\s*[-\u2013\u2014]\s*\d{4})?\)/gu, '').replace(/[,;:\s]+$/u, '');
      series = series.replace(/\s+(?:deluxe|new|revised|updated|expanded|\d+(?:st|nd|rd|th)?)\s+edition$/iu, '');
      const text = tail.replace(/^:\s*/u, '');
      const editionOnly = /^(?:(?:new|deluxe|revised|updated|expanded|annotated|\d+(?:st|nd|rd|th)?)\s+)*(?:edition|ed\.?)$/iu.test(text);
      const subtitle = revisionTitleParts(editionOnly ? '' : text, kind);
      return { series: presentationTitle(series, kind), unit: unitKey(match[2]),
        subtitle: presentationTitle(subtitle.base, kind), run: run ? presentationTitle(run[1], 'unit') : '' };
    };
    const a = parts(left), b = parts(right);
    if (!a || !b || !(a.unit || b.unit)) return null;
    if (a.unit && b.unit && a.unit !== b.unit) return '';
    if (a.series !== b.series) return null;
    if (a.run && b.run && a.run !== b.run) return '';
    const generic = new Set(['the', 'a', 'an', 'and', 'of', 'in', 'to', 'for', 'with', 'book', 'books', 'guide', 'complete', 'collection', 'introduction', 'manual']);
    const distinctive = new Set(a.series.split(' ').filter(word => /\p{L}/u.test(word) && word.length >= 3 && !generic.has(word)));
    if (distinctive.size < 2) return null;
    if (a.subtitle && b.subtitle && a.subtitle !== b.subtitle) return '';
    return 'Related distinctive series with compatible or unspecified volume; subtitle, run or edition identity needs review.';
  }
  function personKey(value) {
    let name = String(value ?? '').normalize('NFKC').toLowerCase().trim();
    name = name.replace(/\s*\((?:author|writer|artist|illustrator|editor|translator|pencill?er|inker|colorist|colourist|letterer)\)\s*$/u, '').trim();
    const comma = /^([^,]+),\s*([^,]+)$/u.exec(name);
    if (comma) name = comma[2] + ' ' + comma[1];
    return name.replace(/['\u2018\u2019]/gu, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').replace(/\s+/gu, ' ').trim();
  }
  function splitPersonName(tokens) {
    let surnameStart = tokens.length - 1;
    while (surnameStart > 1 && SURNAME_PARTICLES.has(tokens[surnameStart - 1])) surnameStart--;
    return {
      given: tokens[0],
      middle: tokens.slice(1, surnameStart),
      surname: tokens.slice(surnameStart).join(' ')
    };
  }
  function authorNameVariant(left, right) {
    const a = personKey(left), b = personKey(right);
    if (!a || !b) return false;
    const accent = name => name.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').normalize('NFC');
    if (accent(a) === accent(b)) return true;
    const l = a.split(' '), r = b.split(' ');
    if (l.length < 2 || r.length < 2) return false;
    if ([...l].sort().join(' ') === [...r].sort().join(' ')) return true;
    const lp = splitPersonName(l), rp = splitPersonName(r);
    if (lp.surname !== rp.surname) return false;
    const given = (x, y) => x === y || x.length === 1 && y.startsWith(x) || y.length === 1 && x.startsWith(y);
    if (!given(lp.given, rp.given)) return false;
    // An omitted middle name is missing information; two explicit incompatible
    // middle names are not silently equivalent. Initials remain review-only.
    return !lp.middle.length || !rp.middle.length || lp.middle.length === rp.middle.length && lp.middle.every((name, index) => given(name, rp.middle[index]));
  }
  function authorRelation(left = [], right = []) {
    const a = (Array.isArray(left) ? left : [left]).map(personKey).filter(Boolean);
    const b = (Array.isArray(right) ? right : [right]).map(personKey).filter(Boolean);
    if (!a.length || !b.length) return 'missing';
    if (a.some(name => b.includes(name))) return 'same';
    if (a.some(name => b.some(other => authorNameVariant(name, other)))) return 'variant';
    return 'different';
  }
  function authorNames(authors, contributors = []) {
    const rows = Array.isArray(contributors) ? contributors : [];
    const writers = rows.filter(row => /^(?:author|writer|story|story writer)$/iu.test(String(row?.role ?? '').trim()))
      .map(row => row?.name).filter(name => typeof name === 'string' && name.trim());
    // Known writer roles take precedence over a mixed creator list. An artist
    // shared by two books must not conceal explicitly different writers.
    const values = writers.length ? writers : Array.isArray(authors) ? authors : [authors];
    return [...new Set(values.filter(name => typeof name === 'string' && name.trim()).map(name => name.trim()))];
  }
  function ambiguousWorks(records, fields, barrier = () => false) {
    return records.some((left, index) => records.slice(index + 1).some(right => {
      if (barrier(left, right)) return true;
      const a = fields(left), b = fields(right);
      if (authorRelation(a.authors, b.authors) === 'different') return true;
      return ['run', 'unitType', 'unit', 'volume', 'issue'].some(field => a[field] && b[field]
        && (['unit', 'volume', 'issue'].includes(field) ? unitKey(a[field]) !== unitKey(b[field]) : personKey(a[field]) !== personKey(b[field])));
    }));
  }
  function unitKey(value) {
    const text = String(value ?? '').trim();
    const fraction = /^(\d+)\/(\d+)$/u.exec(text);
    if (fraction && Number(fraction[2])) return String(Number(fraction[1]) / Number(fraction[2]));
    return /^\d+(?:\.\d+)?$/u.test(text) ? String(Number(text)) : presentationTitle(text, 'unit');
  }
  global.LibraryMatchingPolicy = Object.freeze({ POLICY_VERSION, NORMALIZER_VERSION, presentationTitle, ownershipTitleKeys, fullTitleMatches,
    gameInstallmentConflict, relatedPresentationReason, relatedTitleKeys, trailingTitleQualifier, revisionTitleParts, collectionTitleParts, collectionTitleRelation, revisionWordingConflict, numberedCollectionRelation, personKey, authorRelation, authorNames, unitKey, ambiguousWorks });
}(globalThis));
// END SHARED MATCHING POLICY
/* Pure browser helpers shared by the page overlay and extension pages. */
(function attachFanaticalLibrary(global) {
  'use strict';

  const ROMAN = new Map([['i', '1'], ['ii', '2'], ['iii', '3'], ['iv', '4'], ['v', '5'], ['vi', '6'], ['vii', '7'], ['viii', '8'], ['ix', '9'], ['x', '10']]);
  const FORMAT_WORDS = /\b(?:pdf|cbz|cbr|epub|mobi)\b/giu;
  const indexCache = new WeakMap();
  const contentsIndexCache = new WeakMap();
  // A large private GL database can take several seconds to read and match.
  const GALACTIC_REQUEST_TIMEOUT_MS = 30000;

  function normalizeTitle(value) {
    let result = String(value ?? '').normalize('NFKC')
      .toLowerCase().replace(/&/gu, ' and ').replace(FORMAT_WORDS, ' ')
      .replace(/\bvolume\b|\bvol\.?\b/giu, ' vol ').replace(/[’'`]/gu, '')
      .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
    result = result.replace(/\b(i|ii|iii|iv|v|vi|vii|viii|ix|x)\b/gu, (word) => ROMAN.get(word) ?? word);
    return result.replace(/\s+/gu, ' ');
  }


  // Presentation equality is deliberately narrower than the discovery key:
  // Keep articles, general Roman numerals, preview labels and +/# symbols.
  // Roman numbers after an explicit volume/issue label are unit numbers.
  function presentationTitle(value, kind = 'book') { return global.LibraryMatchingPolicy.presentationTitle(value, kind); }

  function isComicItem(item) {
    if (!item || typeof item !== 'object') return false;
    const kind = String(item.mediaType || item.kind || '').toLowerCase();
    if (kind === 'comic') return true;
    if (kind !== 'book' && kind !== 'other') return false;
    if (item.manualMediaType && item.manualMediaType !== 'comic') return false;
    if (item.manualKind && item.manualKind !== 'comic') return false;
    const bundles = [item.bundle?.title, item.sourceBundle, ...(Array.isArray(item.purchaseOrigins) ? item.purchaseOrigins.map(p => p.bundle?.title) : [])].filter(Boolean);
    if (bundles.some(b => /\b(?:comic|comics|manga|graphic\s+novel)s?\b/iu.test(b))) return true;
    const serialized = JSON.stringify(item);
    return /\b(?:cbz|cbr)\b/iu.test(serialized);
  }

  function mediaOverrideKey(item) {
    if (!item || typeof item !== 'object') return null;
    if (item.sourceItemId) return item.sourceItemId;
    if (item.providerItemId) return item.providerItemId;
    if (item.title) return `manual:${titleKey(item.title)}`;
    return null;
  }

  function relationTitleParts(value, kind) {
    let title = String(value ?? '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
    const revision = global.LibraryMatchingPolicy.revisionTitleParts(title, kind);
    if (revision.qualifier) title = revision.base;
    const edition = /\s*(?:[,;:\-\u2013\u2014]\s*)?((?:\d+(?:st|nd|rd|th)?|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|revised|updated|expanded|annotated|new|deluxe)(?:\s+(?:revised|updated))?\s+(?:edition|ed\.?))\s*$/iu;
    let hasEdition = Boolean(revision.qualifier);
    if (kind === 'software') {
      const version = /^(.*?)\s*(?:[,;:\-\u2013\u2014]\s*)?(?:v(?:ersion)?\.?\s*\d+(?:\.\d+){0,3}|(?:19|20)\d{2})\s*$/iu.exec(title);
      return { primary: normalizeTitle(version?.[1]?.trim() || title), hasVersion: Boolean(revision.qualifier || version?.[1]?.trim()), subtitle: false, qualifier: false, hasEdition: false };
    }
    const stripEdition = () => {
      const found = edition.exec(title);
      if (found && found.index > 0) { title = title.slice(0, found.index).trim(); hasEdition = true; }
    };
    stripEdition();
    const catalog = global.LibraryMatchingPolicy.trailingTitleQualifier(title);
    const qualifier = catalog.qualifier;
    if (qualifier && catalog.base) {
      hasEdition ||= edition.test(' ' + qualifier);
      title = catalog.base; stripEdition();
    }
    const subtitle = /^(.*?)\s*:\s+(.+)$/u.exec(title);
    return { primary: (kind === 'book' || kind === 'comic') ? presentationTitle(subtitle?.[1]?.trim() || title, kind) : normalizeTitle(subtitle?.[1]?.trim() || title), subtitle: Boolean(subtitle),
      complete: presentationTitle(title, kind), qualifier: Boolean(qualifier), hasEdition, hasVersion: false };
  }

  const CANDIDATE_STOP_WORDS = new Set(['the', 'a', 'an', 'and', 'of', 'to', 'in', 'for', 'with', 'by', 'vol', 'volume', 'edition', 'book', 'game', 'software']);
  function candidateTitleKeys(title, kind) {
    const words = normalizeTitle(title).split(' ').filter(word => word.length > 1 && !CANDIDATE_STOP_WORDS.has(word));
    const keys = [...words.map(word => 'word:' + word), ...global.LibraryMatchingPolicy.relatedTitleKeys(title, kind)];
    for (const word of words) if (word.length >= 7 && !/\p{N}/u.test(word)) {
      keys.push('start:' + word.slice(0, 3), 'end:' + word.slice(-3));
    }
    keys.push('primary:' + relationTitleParts(title, kind).primary);
    return [...new Set(keys)];
  }

  function closeTitleSpelling(left, right) {
    const a = Array.from(left); const b = Array.from(right);
    const limit = Math.min(a.length, b.length) >= 16 ? 2 : 1;
    if (Math.min(a.length, b.length) < 8 || Math.abs(a.length - b.length) > limit) return false;
    let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      for (let j = 1; j <= b.length; j++) row[j] = Math.min(row[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (Math.min(...row) > limit) return false;
      previous = row;
    }
    return previous[b.length] <= limit;
  }

  // Candidate rules never prove ownership. Callers must still check media,
  // known authors, runs and numbered units before presenting these warnings.
  function possibleTitleRelation(left, right, kind = 'book') {
    if (global.LibraryMatchingPolicy.gameInstallmentConflict(left, right, kind)) return '';
    const a = normalizeTitle(left); const b = normalizeTitle(right);
    if (!a || !b) return '';
    const numbered = global.LibraryMatchingPolicy.numberedCollectionRelation(left, right, kind);
    if (numbered !== null) return numbered;
    const collection = global.LibraryMatchingPolicy.collectionTitleRelation(left, right, kind);
    if (collection) return collection;
    const presentation = global.LibraryMatchingPolicy.relatedPresentationReason(left, right, kind);
    if (presentation) return presentation;
    if (a === b) return 'Related title presentation; identity needs review.';
    if (global.LibraryMatchingPolicy.revisionWordingConflict(left, right, kind)) return 'Related complete base title with revision or version wording; identity needs review.';
    const access = value => value.replace(/\s+(?:preview|sample|excerpt|read now|demo|trial)$/iu, '').trim();
    if (access(a) === access(b)) return 'Related title, but preview/sample access does not establish the full product.';
    const numbers = value => (value.match(/\d+(?:\.\d+|\/\d+)?/gu) ?? []).join('|');
    const l = relationTitleParts(left, kind); const r = relationTitleParts(right, kind);
    if (['book', 'audiobook'].includes(kind) && l.complete && l.complete === r.complete && (l.qualifier || r.qualifier || l.hasEdition || r.hasEdition)) return 'One title is a shortened or qualified presentation of the other.';
    if (l.primary && l.primary === r.primary) {
      if (kind === 'software' && (l.hasVersion || r.hasVersion) && l.primary.replace(/\s/gu, '').length >= 8) return 'Related software title with different version labels.';
      if (kind === 'book' || kind === 'audiobook') {
        if (!(l.subtitle && r.subtitle) && (l.hasEdition || r.hasEdition)) return 'Related main title with different edition or subtitle wording.';
        // A bare title may have a longer store presentation, even if short.
        // Independently subtitled works are not inferred from a shared prefix.
        if (!(l.subtitle && r.subtitle) && (l.subtitle || r.subtitle || l.qualifier || r.qualifier)
          && l.primary.replace(/\s/gu, '').length >= 4) return 'One title is a shortened or qualified presentation of the other.';
        if (l.subtitle && r.subtitle) return '';
      }
    }
    if (kind === 'game') {
      const collection = value => {
        if (!/\b(?:collection|trilogy|complete pack|ultimate collection)\b/iu.test(value)) return '';
        return normalizeTitle(value).replace(/\b(?:the|complete|ultimate|collection|trilogy|pack)\b/gu, ' ').replace(/\s+/gu, ' ').trim();
      };
      for (const [base, other] of [[collection(left), b], [collection(right), a]]) {
        if (base.length >= 4 && (other === base || other.startsWith(base + ' '))) return 'This game may be included in the named library collection; contents need review.';
      }
    }
    // Do not turn different numbered releases/units into typo warnings.
    if (numbers(a) !== numbers(b)) return '';
    if (closeTitleSpelling(a, b)) return 'The titles have a small spelling difference; review the library item.';
    const words = value => new Set(value.split(' ').filter(word => !CANDIDATE_STOP_WORDS.has(word)));
    const aw = words(a); const bw = words(b);
    const overlap = [...aw].filter(word => bw.has(word)).length;
    if (Math.min(aw.size, bw.size) >= 3 && overlap / new Set([...aw, ...bw]).size >= 0.8) return 'The titles have a close word match; identity needs review.';
    return '';
  }

  function titleKey(value) {
    return normalizeTitle(value).replace(/\b(?:the|a|an)\b/gu, ' ').replace(/\s+/gu, ' ').trim();
  }

  function mediaType(value) {
    const type = String(value ?? '').toLowerCase();
    if (type.includes('comic') || ['book', 'ebook', 'manga', 'graphic_novel', 'graphic novel'].includes(type)) return 'book';
    if (type.includes('audio') && type.includes('book')) return 'audiobook';
    if (type.includes('audio')) return 'audio';
    if (type.includes('software') || type.includes('asset')) return 'software';
    if (type.includes('learn') || type.includes('course')) return 'elearning';
    return type === 'game' ? 'game' : 'other';
  }

  function compatibleMedia(a, b) {
    return mediaType(a) === mediaType(b);
  }

  function trueKeys(value) {
    if (!value || typeof value !== 'object') return [];
    return Object.entries(value).filter(([, enabled]) => enabled === true).map(([name]) => name).sort();
  }

  function verifiedSteamAppId(item) {
    if (item?.externalIds?.steamAppId !== undefined && item?.externalIds?.steamAppId !== null) {
      if (item.externalIds.steamAppIdVerified !== true) return '';
      const raw = String(item.externalIds.steamAppId).trim();
      return /^\d{1,16}$/u.test(raw) ? raw : '';
    }
    if (item?.steam && typeof item.steam === 'object') {
      const type = String(item.steam.type ?? '').trim().toLowerCase();
      const raw = item.steam.id === undefined || item.steam.id === null ? '' : String(item.steam.id).trim();
      return type === 'app' && /^\d{1,16}$/u.test(raw) ? raw : '';
    }
    return '';
  }

  function externalIds(item) {
    const steam = verifiedSteamAppId(item);
    const isbn = item?.externalIds?.isbn ?? item?.isbn;
    return {
      ...(steam ? { steamAppId: steam, steamAppIdVerified: true } : {}),
      ...(validIsbn(isbn) ? { isbn: validIsbn(isbn) } : {})
    };
  }
  function matchingIsbns(item) {
    return [...new Set([item?.externalIds?.isbn, item?.isbn, item?.isbns, item?.evidence?.isbn]
      .flat().map(validIsbn).filter(Boolean))].slice(0, 50);
  }

  function editionBase(value) {
    return normalizeTitle(value).replace(/\s+(?:(?:base(?: game)?|standard|digital deluxe|deluxe|gold|platinum|complete|ultimate|definitive|premium|collectors?|anniversary|remastered|enhanced|goty|game of the year)(?: edition| version)?|(?:\d+(?:st|nd|rd|th)?|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|revised|updated|expanded|annotated|new)(?:\s+(?:revised|updated))?\s+(?:edition|ed)|[\p{L}\p{N}]+ (?:edition|version)|soundtrack|dlc|expansion|season pass|bonus content|complete pack|ultimate collection|collection|trilogy)$/iu, '').trim();
  }

  function gamePackageIdentity(title) {
    const key = scopeKey(title);
    const qualifiers = new Set();
    for (const match of key.matchAll(/\b(deluxe|gold|platinum|complete|ultimate|definitive|premium|collectors?|goty|enhanced|anniversary|remaster(?:ed)?|soundtrack|dlc|expansion|pack|package|bundle|collection|upgrade)\b/gu)) qualifiers.add(match[1].replace(/^collector$/u, 'collectors').replace(/^remaster$/u, 'remastered'));
    if (/\bgame of the year\b/u.test(key)) qualifiers.add('goty');
    if (/\bseason pass\b/u.test(key)) qualifiers.add('season pass');
    if (/\bbonus content\b/u.test(key)) qualifiers.add('bonus content');
    if (/\bdirectors? cut\b/u.test(key)) qualifiers.add('directors cut');
    for (const match of key.matchAll(/([\p{L}\p{N}]+) (?:edition|version)(?:\s|$)/gu)) {
      const name = match[1].replace(/^collector$/u, 'collectors').replace(/^remaster$/u, 'remastered');
      if (!['standard', 'base', 'digital'].includes(name) && !(name === 'year' && qualifiers.has('goty')) && !(name === 'cut' && qualifiers.has('directors cut')) && !(name === 'pass' && qualifiers.has('season pass'))) qualifiers.add(name);
    }
    return [...qualifiers].sort().join('|');
  }

  function differentGamePackage(candidate, owned) {
    return mediaType(candidate?.mediaType ?? candidate?.type) === 'game'
      && mediaType(owned?.mediaType ?? owned?.type) === 'game'
      && gamePackageIdentity(candidate?.title) !== gamePackageIdentity(owned?.title);
  }

  function packageRelationship(candidate, owned, evidence = 'Related game') {
    return { state: 'possible', provenance: 'fanatical', item: owned, editionDifference: true,
      reason: `${evidence}: owned "${owned.title}"; offered "${candidate.title}". Different edition/package; included extras are not verified.` };
  }

  // Only explicitly supplied component metadata is used. Never infer DLC
  // ownership from a parent/base App ID or from marketing text.
  function componentMetadata(raw, fallbackMedia = 'game', depth = 0) {
    if (raw == null || (Array.isArray(raw) && !raw.length)) return {};
    if (!Array.isArray(raw) || depth >= 4) return { componentCoverageUnknown: true };
    let incomplete = false;
    const components = [];
    if (raw.length > 2000) return { componentCoverageUnknown: true };
    for (const entry of raw) {
      const title = typeof (entry?.title ?? entry?.name) === 'string' ? (entry.title ?? entry.name).trim().slice(0, 500) : '';
      if (!title) { incomplete = true; continue; }
      components.push({ sourceItemId: String(entry.sourceItemId ?? entry._id ?? ''), title,
        mediaType: mediaType(entry.mediaType ?? entry.display_type ?? entry.type ?? fallbackMedia), externalIds: externalIds(entry),
        ...bibliographicFields(entry), ...contentsMetadata(entry), componentsComplete: entry.componentsComplete === true,
        ...componentMetadata(entry.components, fallbackMedia, depth + 1) });
    }
    return { components, ...(incomplete ? { componentCoverageUnknown: true } : {}) };
  }

  function validIsbn(value) {
    const isbn = String(value ?? '').replace(/[^0-9X]/giu, '').toUpperCase();
    if (/^\d{9}[\dX]$/u.test(isbn)) {
      if ([...isbn].reduce((sum, digit, index) => sum + (digit === 'X' ? 10 : Number(digit)) * (10 - index), 0) % 11) return '';
      const base = `978${isbn.slice(0, 9)}`;
      return base + ((10 - [...base].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0) % 10) % 10);
    }
    return /^97[89]\d{10}$/u.test(isbn) && [...isbn].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0) % 10 === 0 ? isbn : '';
  }

  // Only catalog identity leaves survive. No raw metadata, purchase IDs or URLs.
  function bibliographicFields(raw) {
    const result = {};
    for (const name of ['language', 'edition', 'series', 'run', 'volume', 'issue', 'publisher']) {
      if (typeof raw?.[name] === 'string' && raw[name].trim()) result[name] = raw[name].trim().slice(0, 500);
    }
    const authors = global.LibraryMatchingPolicy.authorNames(raw?.authors ?? raw?.author, raw?.contributors);
    const names = [...new Set(authors.filter(value => typeof value === 'string').map(value => value.trim().slice(0, 500)).filter(Boolean))].slice(0, 50);
    if (names.length) result.authors = names;
    return result;
  }

  function scopeKey(value) {
    return String(value ?? '').normalize('NFKC').toLowerCase().replace(/&/gu, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/gu, ' ');
  }
  function numberKey(value, unitType) {
    const text = String(value ?? '').trim();
    if (unitType === 'component') return text.replace(/\s+/gu, ' ');
    const fraction = /^(\d+)\/(\d+)$/u.exec(text);
    if (fraction && Number(fraction[2])) return String(Number(fraction[1]) / Number(fraction[2]));
    return /^\d+(?:\.\d+)?$/u.test(text) ? String(Number(text)) : scopeKey(text);
  }
  function contentKey(entry) {
    return JSON.stringify([scopeKey(entry.series), scopeKey(entry.run), entry.unitType, numberKey(entry.number, entry.unitType), scopeKey(entry.language)]);
  }
  function contentsMetadata(raw) {
    if (raw?.contents === undefined) return {};
    if (!Array.isArray(raw.contents) || raw.contents.length > 2000) return { contentsCoverageUnknown: true };
    let incomplete = false;
    const contents = [];
    for (const entry of raw.contents) {
      if (!entry || typeof entry.series !== 'string' || !entry.series.trim()
        || !['issue', 'volume', 'annual', 'special', 'component'].includes(entry.unitType)
        || typeof entry.number !== 'string' || !entry.number.trim()
        || !['full', 'excerpt'].includes(entry.completeness)
        || ['issue', 'volume', 'annual'].includes(entry.unitType) && (!/^\d+(?:\.\d+|\/\d+)?$/u.test(entry.number.trim()) || /\/0+$/u.test(entry.number.trim()))) { incomplete = true; continue; }
      const unit = { series: entry.series.trim().slice(0, 500), run: typeof entry.run === 'string' ? entry.run.trim().slice(0, 500) : '',
        unitType: entry.unitType, number: numberKey(entry.number, entry.unitType).slice(0, 500), language: typeof entry.language === 'string' ? entry.language.trim().slice(0, 500) : '', completeness: entry.completeness };
      if (unit.number) contents.push(unit); else incomplete = true;
    }
    const excerptKeys = new Set(contents.filter(entry => entry.completeness === 'excerpt').map(contentKey));
    if (contents.some(entry => entry.completeness === 'full' && excerptKeys.has(contentKey(entry)))) incomplete = true;
    return { contents: [...new Map(contents.map(entry => [contentKey(entry) + ':' + entry.completeness, entry])).values()],
      contentsComplete: raw.contentsComplete === true && !incomplete,
      ...(incomplete ? { contentsCoverageUnknown: true } : {}) };
  }

  function plainProduct(raw) {
    if (!raw?._id || typeof raw.name !== 'string' || !raw.name.trim()) return null;
    return { sourceItemId: String(raw._id), title: raw.name.trim().slice(0, 500), slug: typeof raw.slug === 'string' ? raw.slug.trim() : '',
      mediaType: mediaType(raw.display_type ?? raw.type), externalIds: externalIds(raw), drm: trueKeys(raw.drm), platforms: trueKeys(raw.platforms ?? raw.os),
      ...bibliographicFields(raw), ...contentsMetadata(raw), ...componentMetadata(raw.components, raw.display_type ?? raw.type),
      componentsComplete: raw.componentsComplete === true,
      availability: { soldOut: raw.soldOut === true, lowStock: raw.low_stock === true, regionAvailable: raw.regionAvailable !== false, storeVisible: raw.storeVisible !== false } };
  }
  const completeBundleCatalogues = new WeakSet();
  const bundleOverlapProducts = new WeakSet();
  function isBundleOverlapProduct(product) { return bundleOverlapProducts.has(product); }
  function isCompleteBundleCatalogue(parsed) { return completeBundleCatalogues.has(parsed); }
  function parseBundle(raw, routeKind = 'standard') {
    if (!raw || !raw._id || typeof raw.name !== 'string' || !raw.name.trim()) throw new Error('Fanatical bundle response is missing its identity.');
    const pickMix = routeKind === 'pick-mix' || Array.isArray(raw.products) && Array.isArray(raw.tiers);
    const groups = pickMix ? [] : (Array.isArray(raw.bundles) ? raw.bundles : []).map((group, index) => ({ index, price: group?.price ?? null, products: (Array.isArray(group?.games) ? group.games : []).map(plainProduct).filter(Boolean) }));
    const products = pickMix ? (Array.isArray(raw.products) ? raw.products : []).map(plainProduct).filter(Boolean) : groups.flatMap(group => group.products);
    const tiers = pickMix ? (Array.isArray(raw.tiers) ? raw.tiers : []).map(tier => ({ id: String(tier?._id ?? ''), quantity: Number(tier?.quantity ?? 0), price: tier?.price ?? {} })).filter(tier => tier.quantity > 0) : groups.map(group => ({ id: String(group.index), price: group.price }));
    const bundle = { sourceItemId: String(raw._id), title: raw.name.trim(), slug: typeof raw.slug === 'string' ? raw.slug.trim() : '' };
    const parsed = { kind: pickMix ? 'pick-mix' : 'standard', ...bundle, bundle, products, groups, tiers, order: pickMix && Array.isArray(raw.ordering) ? raw.ordering.map(String) : [] };
    // Only the validated full endpoint catalogue can establish bundle context.
    const sourceGroups = pickMix ? [raw.products] : (Array.isArray(raw.bundles) ? raw.bundles.map(group => group?.games) : null);
    const complete = Array.isArray(sourceGroups) && sourceGroups.length > 0 && sourceGroups.every(Array.isArray)
      && sourceGroups.flat().length === products.length && products.length > 1
      && (!pickMix || Array.isArray(raw.tiers) && raw.tiers.length > 0 && tiers.length === raw.tiers.length)
      && !raw.hasMore && !raw.nextPage && !raw.pagination && raw.complete !== false && raw.incomplete !== true;
    if (complete) {
      completeBundleCatalogues.add(parsed);
      sourceGroups.flat().forEach((rawProduct,index)=>{
        if (/\b(?:pdf|epub|mobi|cbz|cbr|audiobook)\b/iu.test([rawProduct.format,rawProduct.formats,rawProduct.metadata?.format].flat().filter(Boolean).join(' '))) bundleOverlapProducts.add(products[index]);
      });
    }
    return parsed;
  }

  // A dotted game acronym names the same game as its undotted form (F.E.A.R. 2 and FEAR 2). Only the
  // dots between single letters are removed; numbers, subtitles and edition words still decide.
  function gameAcronymKey(title) {
    return global.LibraryMatchingPolicy.presentationTitle(String(title ?? '').replace(/\b(?:[A-Za-z]\.){2,}[A-Za-z]\.?(?=$|[\s:,\-\u2013\u2014)\]])/gu, value => value.replace(/\./gu, '')), 'game');
  }
  const titlesMatchFully = (offered, owned, media) => global.LibraryMatchingPolicy.fullTitleMatches(offered, owned, media)
    || media === 'game' && Boolean(gameAcronymKey(offered)) && gameAcronymKey(offered) === gameAcronymKey(owned);

  function makeIndexes(items) {
    if (indexCache.has(items)) return indexCache.get(items);
    const byId = new Map(); const bySteam = new Map(); const byIsbn = new Map(); const byTitle = new Map(); const byBase = new Map();
    const byPresentation = new Map(); const byPossibleTitle = new Map();
    for (const item of items ?? []) {
      if (!item) continue;
      if (item.sourceItemId) byId.set(String(item.sourceItemId), item);
      const ids = externalIds(item);
      if (ids.steamAppId) bySteam.set(ids.steamAppId, [...(bySteam.get(ids.steamAppId) ?? []), item]);
      for (const isbn of matchingIsbns(item)) byIsbn.set(isbn, [...(byIsbn.get(isbn) ?? []), item]);
      const key = `${mediaType(item.mediaType ?? item.type)}:${titleKey(item.title)}`;
      if (item.title) byTitle.set(key, [...(byTitle.get(key) ?? []), item]);
      for (const key of global.LibraryMatchingPolicy.ownershipTitleKeys(item.title,mediaType(item.mediaType ?? item.type))) {
        const presentation = mediaType(item.mediaType ?? item.type) + ':' + key;
        if (item.title) byPresentation.set(presentation, [...(byPresentation.get(presentation) ?? []), item]);
      }
      for (const token of candidateTitleKeys(item.title, mediaType(item.mediaType ?? item.type))) {
        const possible = mediaType(item.mediaType ?? item.type) + ':' + token;
        byPossibleTitle.set(possible, [...(byPossibleTitle.get(possible) ?? []), item]);
      }
      if (item.title && mediaType(item.mediaType ?? item.type) === 'game') {
        const acronym = 'game:acronym:' + gameAcronymKey(item.title);
        byPresentation.set(acronym, [...(byPresentation.get(acronym) ?? []), item]);
      }
      const base = `${mediaType(item.mediaType ?? item.type)}:${editionBase(item.title)}`;
      if (item.title) byBase.set(base, [...(byBase.get(base) ?? []), item]);
    }
    const index = { byId, bySteam, byIsbn, byTitle, byBase, byPresentation, byPossibleTitle };
    indexCache.set(items, index);
    return index;
  }

  function identityConflicts(candidate, owned, edition = false) {
    const left = bibliographicFields(candidate); const right = bibliographicFields(owned.evidence ? { ...owned.evidence, title: owned.title } : owned);
    const reasons = [];
    if (global.LibraryMatchingPolicy.gameInstallmentConflict(candidate.title, owned.title, mediaType(candidate.mediaType ?? candidate.kind))) reasons.push('Different game installment');
    const offeredIsbns = matchingIsbns(candidate), ownedIsbns = matchingIsbns(owned);
    const sharedIsbn = offeredIsbns.some(isbn => ownedIsbns.includes(isbn));
    const authors = global.LibraryMatchingPolicy.authorRelation(left.authors,right.authors);
    if (authors === 'different') reasons.push('Different known authors');
    if (edition && authors === 'variant' && !sharedIsbn) reasons.push('Author name variation needs review');
    for (const field of ['run', 'issue', 'volume', ...(edition ? ['series', 'edition', 'language'] : [])]) {
      const normalize = ['volume', 'issue'].includes(field) ? global.LibraryMatchingPolicy.unitKey : scopeKey;
      if (left[field] && right[field] && normalize(left[field]) !== normalize(right[field])) reasons.push(`Different ${field}`);
    }
    const offeredUnits = offerContents({ ...left, title: candidate.title }).entries;
    const ownedUnits = offerContents({ ...right, title: owned.title }).entries;
    if (offeredUnits.length === 1 && ownedUnits.length === 1) {
      for (const name of ['series', 'run', 'unitType']) {
        // Explicit metadata conflicts above remain authoritative; derived
        // series labels use the bounded book-title presentation rule.
        const sameSeries = name === 'series' && mediaType(candidate.mediaType ?? candidate.kind) === 'book'
          && global.LibraryMatchingPolicy.presentationTitle(offeredUnits[0].series+' vol '+offeredUnits[0].number, 'book') === global.LibraryMatchingPolicy.presentationTitle(ownedUnits[0].series+' vol '+ownedUnits[0].number, 'book');
        if (!sameSeries && offeredUnits[0][name] && ownedUnits[0][name] && scopeKey(offeredUnits[0][name]) !== scopeKey(ownedUnits[0][name])) reasons.push(`Different ${name}`);
      }
      if (numberKey(offeredUnits[0].number) !== numberKey(ownedUnits[0].number)) reasons.push('Different issue/volume');
    }
    if (edition) {
      if (global.LibraryMatchingPolicy.revisionWordingConflict(candidate.title, owned.title, mediaType(candidate.mediaType))) reasons.push('Different revision wording');
      const limited = title => /\b(?:preview|sample|excerpt|read\s+now|demo|trial)\b/iu.test(title);
      if (limited(candidate.title) !== limited(owned.title)) reasons.push('Preview/sample and full-product access differ');
      if (offeredIsbns.length && ownedIsbns.length && !sharedIsbn) reasons.push('Different validated ISBNs');
      if (editionBase(candidate.title) === editionBase(owned.title) && normalizeTitle(candidate.title) !== normalizeTitle(owned.title)
        && (mediaType(candidate.mediaType) !== 'game' || gamePackageIdentity(candidate.title) !== gamePackageIdentity(owned.title))) reasons.push('Different edition/package wording');
    }
    return reasons;
  }

  function relationshipMatch(item, library) {
    const candidateBase = editionBase(item.title);
    if (!candidateBase || /^(?:the|a|an|edition|version|game|book|volume)$/u.test(candidateBase)) return null;
    for (const owned of makeIndexes(library).byBase.get(`${mediaType(item.mediaType ?? item.type)}:${candidateBase}`) ?? []) {
      if (!compatibleMedia(item.mediaType ?? item.type, owned.mediaType ?? owned.type)) continue;
      const ownedBase = editionBase(owned.title);
      if (ownedBase !== candidateBase) continue;
      if (identityConflicts(item, owned).length) continue;
      const differs = titleKey(item.title) !== titleKey(owned.title);
      if (differs) return { item: owned, reason: `Owned "${owned.title}"; offered "${item.title}". Related edition/package; ${identityConflicts(item, owned, true).join('; ') || 'edition identity needs review'}.` };
    }
    return null;
  }

  function classify(item, libraryItems, ancestors = new Set(), componentProof = false) {
    if (ancestors.has(item)) return { state: 'possible', provenance: null, reason: 'Component coverage could not be verified.' };
    const visited = new Set(ancestors); visited.add(item);
    const library = Array.isArray(libraryItems) ? libraryItems : [];
    const indexes = makeIndexes(library);
    const id = String(item?.sourceItemId ?? item?._id ?? '');
    if (id && indexes.byId.has(id)) {
      const owned=indexes.byId.get(id),differences=identityConflicts(item,owned,true);
      const offeredMedia=mediaType(item.mediaType??item.type),ownedMedia=mediaType(owned.mediaType??owned.type);
      if(offeredMedia!=='other'&&ownedMedia!=='other'&&offeredMedia!==ownedMedia)differences.push('Different media type');
      if(differentGamePackage(item,owned))differences.push('Different game package');
      return {state:differences.length?'possible':'owned',provenance:'fanatical',item:owned,purchaseItems:[owned],
        reason:differences.length?'Same Fanatical product ID, but '+differences.join('; ')+'. Review the library item.':'exact Fanatical product ID'};
    }
    const ids = externalIds(item);
    const media = mediaType(item?.mediaType ?? item?.type);
    const steamMatches = (indexes.bySteam.get(ids.steamAppId) ?? []).filter((owned) => compatibleMedia(media, owned.mediaType ?? owned.type));
    const steamDifference = steamMatches.find((owned) => differentGamePackage(item, owned));
    const components = Array.isArray(item?.components) ? item.components : [];
    const uniqueComponents = [...new Map(components.map((component) => [component?.sourceItemId || `${mediaType(component?.mediaType)}:${titleKey(component?.title)}`, component])).values()];
    if (uniqueComponents.length) {
      const componentMatches = uniqueComponents.map((component) => classify(component, library, visited, true));
      const owned = componentMatches.filter((match) => match.state === 'owned').length;
      if (owned === uniqueComponents.length && !item.componentCoverageUnknown && item.componentsComplete === true) return { state: 'owned', provenance: 'fanatical', reason: 'all enumerable components owned' };
      if (owned) {
        const evidence = steamDifference ?? componentMatches.find((match) => match.state === 'owned' && match.item)?.item;
        return { state: item.componentCoverageUnknown ? 'possible' : 'partial', provenance: 'fanatical', owned, total: uniqueComponents.length,
          reason: 'some enumerable components owned', ...(media === 'game' && evidence ? { item: evidence, editionDifference: true,
            reason: `Verified ${owned}/${uniqueComponents.length} listed components; owned "${evidence.title}"; offered "${item.title}". Full package coverage is not verified.${item.componentCoverageUnknown ? ' Additional component metadata is unreadable.' : ''}` } : {}) };
      }
    }
    const hasComponents = uniqueComponents.length > 0 || item?.componentCoverageUnknown === true;
    const titleMatches = [...new Set([...(indexes.byTitle.get(`${media}:${titleKey(item?.title)}`) ?? []),
      ...(indexes.byPresentation.get(media + ':' + presentationTitle(item?.title, media)) ?? []),
      ...(media === 'game' ? indexes.byPresentation.get('game:acronym:' + gameAcronymKey(item?.title)) ?? [] : [])])];
    const compatibleTitles = titleMatches.filter(owned => !identityConflicts(item, owned).length);
    const policy=global.LibraryMatchingPolicy;
    const full=compatibleTitles.filter(owned=>titlesMatchFully(item.title,owned.title,media)&&!differentGamePackage(item,owned)&&!identityConflicts(item,owned,true).length);
    const ambiguous=policy.ambiguousWorks(full,bibliographicFields);
    const exact = compatibleTitles.find((owned) => !differentGamePackage(item, owned) && !identityConflicts(item, owned, true).length
      && titlesMatchFully(item.title,owned.title,media) && !ambiguous);
    if (exact && !hasComponents) return { state: 'owned', provenance: 'fanatical', item: exact, purchaseItems: full, reason: 'exact normalized title' };
    const steam = steamMatches.find((owned) => !differentGamePackage(item, owned));
    const steamProvesProduct = steam && !hasComponents && !componentProof && !identityConflicts(item, steam, true).length && (media !== 'game' || !gamePackageIdentity(item?.title));
    if (steamProvesProduct) return { state: 'owned', provenance: 'fanatical', item: steam, purchaseItems: [steam], reason: 'exact Steam App ID' };
    const isbnCandidates = [...new Set(matchingIsbns(item).flatMap(isbn => indexes.byIsbn.get(isbn) ?? []))];
    const isbnMatches = isbnCandidates.filter(owned => compatibleMedia(media, owned.mediaType ?? owned.type) && !identityConflicts(item, owned, true).length);
    const isbn = !policy.ambiguousWorks(isbnMatches, bibliographicFields) && isbnMatches[0];
    if (isbn && compatibleMedia(media, isbn.mediaType ?? isbn.type)) return { state: 'owned', provenance: 'fanatical', item: isbn, purchaseItems: [isbn], reason: 'exact ISBN' };
    const isbnRelated = isbnCandidates.find(owned => compatibleMedia(media, owned.mediaType ?? owned.type) && !identityConflicts(item, owned).length);
    if (isbnRelated) return { state: 'possible', provenance: 'fanatical', item: isbnRelated, reason: `Owned "${isbnRelated.title}"; offered "${item.title}". Shared validated ISBN but ${identityConflicts(item, isbnRelated, true).join('; ') || 'edition identity needs review'}.` };
    if (steamDifference) return {...packageRelationship(item, steamDifference, 'Shared Steam App ID identifies the base game only'),candidates:[...new Set([steamDifference,...steamMatches.filter(owned=>!identityConflicts(item,owned).length)])]};
    const titleDifference = titleMatches.find((owned) => differentGamePackage(item, owned));
    if (titleDifference) return packageRelationship(item, titleDifference, 'Normalized title hides a package difference');
    if (hasComponents && (steam || exact)) return packageRelationship(item, steam || exact, 'Package component coverage is unknown');
    if (steam) return packageRelationship(item, steam, 'Shared Steam App ID does not verify this product/component');
    const pool = new Set(compatibleTitles);
    for (const owned of indexes.byBase.get(media + ':' + editionBase(item.title)) ?? []) pool.add(owned);
    for (const key of candidateTitleKeys(item.title, media)) for (const owned of indexes.byPossibleTitle.get(media + ':' + key) ?? []) pool.add(owned);
    const candidates = [...pool].filter(owned => !identityConflicts(item, owned).length).map(owned => {
      const relatedEdition = editionBase(item.title) === editionBase(owned.title) && titleKey(item.title) !== titleKey(owned.title);
      const reason = compatibleTitles.includes(owned) ? identityConflicts(item, owned, true).join('; ') || 'Title identity needs review'
        : relatedEdition ? 'Related edition/package; identity needs review' : possibleTitleRelation(item.title, owned.title, media);
      return { item: owned, reason };
    }).filter(candidate => candidate.reason).sort((a, b) => globalThis.LibraryTitleSort.compare(a.item.title,b.item.title));
    if (candidates.length) return { state: 'possible', provenance: 'fanatical', item: candidates[0].item,
      candidates: candidates.map(candidate => candidate.item), editionDifference: media === 'game',
      reason: candidates.map(candidate => `Owned "${candidate.item.title}"; offered "${item.title}". ${candidate.reason}.`).join('\n') };
    const relation = relationshipMatch(item ?? {}, library);
    if (relation) return media === 'game' ? packageRelationship(item, relation.item, relation.reason) : { state: 'possible', provenance: 'fanatical', item: relation.item, reason: relation.reason };
    return { state: 'new', provenance: null };
  }

  function offerContents(item) {
    const explicit = contentsMetadata(item);
    if (explicit.contents?.length || explicit.contentsCoverageUnknown) return { entries: explicit.contents ?? [], complete: explicit.contentsComplete === true, uncertain: explicit.contentsCoverageUnknown === true, source: 'Explicit catalog contents' };
    // Title ranges are comparison targets, never an owned collection assertion.
    const match = /^(.*?)\s+(?:\((\d{4})\)\s*)?(?:(vol(?:ume)?s?\.?|issues?)\s*|#)(\d+(?:\.\d+|\/\d+)?)(?:\s*[-–]\s*(\d+))?\s*$/iu.exec(String(item?.title ?? ''));
    if (!match || !match[1].trim()) return { entries: [], complete: false, uncertain: false };
    const series = item.series || match[1].trim(); const run = item.run || match[2] || ''; const language = item.language || '';
    const first = numberKey(match[4]); const last = match[5] ? Number(match[5]) : null;
    if (last !== null && (!Number.isInteger(Number(first)) || last < Number(first) || last - Number(first) >= 2000)) return { entries: [], complete: false, uncertain: true };
    const numbers = last === null ? [first] : Array.from({ length: last - Number(first) + 1 }, (_, index) => String(Number(first) + index));
    return { entries: numbers.map(number => ({ series, run, language, unitType: /^vol/iu.test(match[3] || '') ? 'volume' : 'issue', number, completeness: 'full' })), complete: false, uncertain: false, source: 'Title-derived comparison targets' };
  }

  const permanent = record => ['owned', 'claimed'].includes(record?.ownership);
  function localContents(items) {
    const entries = [];
    for (const item of items) {
      const target = offerContents(item);
      if (target.uncertain || /\b(?:sample|excerpt|preview)\b/iu.test(item.title)) continue;
      // Explicit metadata or a single purchased issue/volume supplies evidence.
      if (!item.contents?.length && target.entries.length !== 1) continue;
      const conflicts = new Set(target.entries.filter(entry => entry.completeness === 'excerpt').map(contentKey));
      for (const entry of target.entries) if (entry.completeness === 'full' && !conflicts.has(contentKey(entry))) entries.push({ ...entry, evidence: [{ provider: 'fanatical', ownership: 'owned', title: item.title, relationship: 'contains', item,
        reason: target.source, evidence: { source: 'Fanatical purchase metadata', checkedAt: item.purchaseDate || null } }] });
    }
    return entries;
  }
  function coverageFor(target, local, result) {
    const unitToken = entry => JSON.stringify([scopeKey(entry.series), entry.unitType, numberKey(entry.number, entry.unitType)]);
    const build = entries => {
      const index = new Map();
      for (const entry of entries) { const id = unitToken(entry); const rows = index.get(id) ?? []; rows.push(entry); index.set(id, rows); }
      return index;
    };
    if (!contentsIndexCache.has(local)) contentsIndexCache.set(local, build(local));
    const localIndex = contentsIndexCache.get(local);
    const externalIndex = build([...(result?.coverage?.covered ?? []), ...(result?.coverage?.possibleCovered ?? []).map(entry => ({ ...entry, uncertain: true }))].map(entry=>({...entry,central:true})));
    const units = [...new Map(target.entries.filter(entry => entry.completeness === 'full').map(entry => [contentKey(entry), entry])).values()];
    const covered = []; const missing = []; const possibleCovered = [];
    for (const entry of units) {
      const confirmed = []; const possible = [];
      for (const candidate of [...(localIndex.get(unitToken(entry)) ?? []), ...(externalIndex.get(unitToken(entry)) ?? [])]) {
        if (candidate.completeness !== 'full') continue;
        if (entry.run && candidate.run && scopeKey(entry.run) !== scopeKey(candidate.run) || entry.language && candidate.language && scopeKey(entry.language) !== scopeKey(candidate.language)) continue;
        const evidence = (candidate.evidence ?? []).filter(record => permanent(record) && (record.provider !== 'fanatical' || !candidate.central));
        // No catalog/local row carries trusted GL parent scope. Named equality
        // remains Possible even when local and central evidence are combined.
        if (entry.unitType !== 'component' && !candidate.uncertain && entry.run && entry.language && candidate.run && candidate.language && contentKey(entry) === contentKey(candidate)) confirmed.push(...evidence);
        else possible.push(...evidence);
      }
      if (confirmed.length) covered.push({ ...entry, evidence: confirmed });
      else { missing.push(entry); if (possible.length) possibleCovered.push({ ...entry, evidence: possible }); }
    }
    const scopeUncertain = target.uncertain || units.some(entry => !entry.run || !entry.language) || possibleCovered.length > 0;
    return { total: units.length, owned: covered.length, complete: units.length > 0 && units.length === covered.length && !scopeUncertain,
      contentsComplete: target.complete, scopeUncertain, covered, possibleCovered, missing };
  }

  function mergeGalactic(local, result, product, coverage = null) {
    if (!product && local?.state === 'owned') return local;
    product ||= local?.offered || {};
    // Structured, validated identity evidence from GL (MATCH_ITEMS identityBasis): the
    // offered product's verified Steam AppID equals the saved record's validated AppID.
    // Reason text is for people and is never interpreted. Older GL versions and
    // responses without this exact evidence keep the conservative installment safeguard.
    const steamAppVerified = record => Boolean(externalIds(product).steamAppId) && record?.evidence?.identityBasis === 'steam-app-id';
    if (result && mediaType(product.mediaType ?? product.kind) === 'game') result = {...result, ...Object.fromEntries(['matches','possibleMatches','partialMatches'].map(key => [key, (result[key] ?? []).filter(record => steamAppVerified(record) || !global.LibraryMatchingPolicy.gameInstallmentConflict(product.title, record.title, 'game'))]))};
    const records = (result?.matches ?? []).filter(record => record.provider !== 'fanatical');
    const strongEdition = record => {
      if (!['book', 'audiobook'].includes(mediaType(product.mediaType)) || record.relationship === 'same-edition') return true;
      const isbns = matchingIsbns(product);
      const authors = bibliographicFields(product).authors;
      return Boolean(isbns.some(isbn => matchingIsbns(record).includes(isbn))
        || global.LibraryMatchingPolicy.fullTitleMatches(product.title, record.title, mediaType(product.mediaType))
          && global.LibraryMatchingPolicy.authorRelation(authors, bibliographicFields(record.evidence || record).authors) === 'same');
    };
    const acceptedExact = record => permanent(record) && !(local.editionDifference && !record.title) && record.relationship !== 'same-work' && record.relationship !== 'contains'
      && strongEdition(record) && !(steamAppVerified(record) ? identityConflicts(product, record, true).filter(r => r !== 'Different game installment') : identityConflicts(product, record, true)).length && !differentGamePackage(product, { ...record, mediaType: product.mediaType });
    const exact = records.find(acceptedExact);
    const independentOwnershipMatches=global.FanaticalLibrary.presentation.gamePurchase(product,local)
      ?records.filter(acceptedExact).filter(global.FanaticalLibrary.presentation.independentGameOwnership):[];
    let match = local;
    if (local.state !== 'owned') {
      if (exact) match = { state: 'owned-elsewhere', provenance: exact.provider, item: exact, reason: exact.reason || 'exact Galactic Library match' };
      else if (coverage?.owned) {
        const external = coverage.covered.flatMap(entry => entry.evidence).find(record => record.provider !== 'fanatical');
        match = { state: coverage.complete && coverage.contentsComplete ? (external ? 'owned-elsewhere' : 'owned') : 'partial', item: coverage.covered[0]?.evidence[0],
          provenance: external?.provider || 'fanatical', owned: coverage.owned, total: coverage.total, reason: 'Verified full contents across owned collections' };
      }
      else if (local.state === 'new') {
        const possible = [...records, ...(result?.possibleMatches ?? [])].find(record => record.provider !== 'fanatical');
        if (possible) match = { state: 'possible', provenance: possible.provider, item: possible, ownershipReview: !permanent(possible),
          reason: `Library item "${possible.title || 'Unnamed record'}": ${possible.reason || possible.relationship || 'Related edition needs review'}${!permanent(possible) ? `; ${possible.ownership || 'unknown'} ownership` : ''}.`, editionDifference: permanent(possible) && possible.title !== product.title };
        else if (coverage?.possibleCovered.length) match = { state: 'possible', provenance: coverage.possibleCovered[0]?.evidence[0]?.provider, reason: 'Potential contents coverage needs run/language confirmation' };
      }
    }
    const centralFanatical=[...(result?.matches??[]),...(result?.possibleMatches??[]),...(result?.partialMatches??[])].filter(record=>record?.provider==='fanatical');
    if(match.state==='new'&&centralFanatical.length){const record=centralFanatical[0];match={state:'possible',provenance:'fanatical',item:record,ownershipReview:true,reason:'Fanatical copy in Galactic Library: "'+record.title+'". It is absent from the current local purchase snapshot; rescan Fanatical before deciding ownership.'};}
    return { ...match, offered: product, localMatch: local, externalResult: result, coverage, ...(independentOwnershipMatches.length?{independentOwnershipMatches}:{}), ...(centralFanatical.length?{centralFanaticalIgnored:true}:{}) };
  }
  function galacticRequestItems(products, softwareSupported = false, { apiVersion = 1, identifiers: advertisedIdentifiers = ['isbn', 'asin', 'workId', 'steamAppId'] } = {}) {
    const supported = new Set(['game', 'book', 'audiobook', ...(softwareSupported ? ['software'] : [])]);
    const allowSteamAppId = apiVersion >= 2 && (!Array.isArray(advertisedIdentifiers) || advertisedIdentifiers.includes('steamAppId'));
    return (Array.isArray(products) ? products : []).filter((product) => product?.sourceItemId && typeof product?.title === 'string' && supported.has(mediaType(product.mediaType))).map((product) => {
      const kind = mediaType(product.mediaType);
      const data = bibliographicFields(product); delete data.publisher;
      const isbns = matchingIsbns(product), isbn = isbns.length === 1 ? isbns[0] : isbns;
      const verifiedSteam = allowSteamAppId && kind === 'game' ? externalIds(product).steamAppId : '';
      const ids = { ...(isbns.length ? { isbn } : {}), ...(verifiedSteam ? { steamAppId: verifiedSteam } : {}) };
      const target = offerContents(product);
      return { requestId: String(product.sourceItemId).slice(0, 500), title: product.title.trim().slice(0, 500), mediaType: kind, excludeProviders: ['fanatical'], ...data,
        ...(Object.keys(ids).length ? { identifiers: ids } : {}), ...(target.entries.length ? { contents: target.entries, contentsComplete: target.complete } : {}) };
    }).filter(product => product.title);
  }

  function galacticBatches(requests) {
    const batches = []; let batch = []; let units = 0;
    for (const item of requests) {
      const size = item.contents?.length || 0;
      if (size > 2000) throw new Error('Too many contents targets');
      if (batch.length === 500 || units + size > 20000) { batches.push(batch); batch = []; units = 0; }
      batch.push(item); units += size;
    }
    if (batch.length) batches.push(batch);
    return batches;
  }
  function flattenProducts(products) {
    const rows = []; const seen = new Set();
    const visit = (item, depth) => { if (!item || seen.has(item) || depth > 4) return; seen.add(item); rows.push(item); for (const component of item.components ?? []) visit(component, depth + 1); };
    for (const item of products) visit(item, 0);
    return rows;
  }
  function classifyWithHistory(product, library, historicalItems) {
    const local = classify(product, library);
    if (local.state === 'owned' || !historicalItems?.length) return local;
    const previous = classify(product, historicalItems);
    if (previous.state === 'new') return local;
    // Components must warn individually: an aggregate history-only assertion
    // never proves this product or its contents.
    const records = [previous.item, ...(previous.candidates ?? [])].filter(Boolean);
    if (!records.length) return local;
    const candidates = [...new Set(records)].map(record => ({ ...record, historical: true, ownership: 'unknown' }));
    if (local.state === 'partial') return { ...local, historicalItems: candidates };
    return { ...local, state: 'possible', provenance: 'fanatical', ownershipReview: true,
      item: local.item ?? candidates[0], candidates: [...(local.candidates ?? []), ...candidates], historicalItems: candidates,
      reason: [local.reason, 'Previously recorded in this Fanatical profile, but not observed in the current snapshot. Current ownership needs review.'].filter(Boolean).join(' ') };
  }
  function resolveProduct(product, library, localUnits, lookup, depth = 0, historicalItems = []) {
    const local = classifyWithHistory(product, library, historicalItems);
    const queried = lookup(product);
    const result = local.state === 'owned' && queried?.lookupIncomplete ? null : queried;
    const target = offerContents(product);
    const coverage = target.entries.length ? coverageFor(target, localUnits, result) : null;
    const resolved = mergeGalactic(local, result, product, coverage);
    resolved.contentsLookupIncomplete = target.entries.length > 0 && Boolean(result) && !result.coverage;
    resolved.lookupIncomplete = result?.lookupIncomplete === true && local.state !== 'owned';
    if (resolved.lookupIncomplete && resolved.state === 'new') resolved.state = 'unchecked';
    if (depth > 4 || ['owned', 'owned-elsewhere'].includes(resolved.state) || !product.components?.length) return resolved;
    const components = [...new Map(product.components.map(item => [item.sourceItemId || `${item.mediaType}:${normalizeTitle(item.title)}`, item])).values()];
    const matches = components.map(item => resolveProduct(item, library, localUnits, lookup, depth + 1, historicalItems));
    const owned = matches.filter(match => ['owned', 'owned-elsewhere'].includes(match.state)).length;
    resolved.componentMatches = matches;
    resolved.lookupIncomplete ||= matches.some(match => match.lookupIncomplete);
    if (owned) {
      resolved.state = product.componentCoverageUnknown ? 'possible' : owned === components.length && product.componentsComplete === true ? 'owned-elsewhere' : 'partial';
      resolved.owned = owned; resolved.total = components.length;
      resolved.reason = `Verified ${owned}/${components.length} listed components${product.componentsComplete === true ? '' : '; full package contents are not established'}.`;
      if (resolved.item?.title) resolved.reason += ` owned "${resolved.item.title}"; offered "${product.title}".`;
      if (product.componentCoverageUnknown) resolved.reason += ' Some component metadata is unreadable.';
    } else if (matches.some(match => match.state === 'possible') && ['new', 'unchecked'].includes(resolved.state)) {
      resolved.state = 'possible'; resolved.reason = 'Related library items for listed components need review.';
      resolved.ownershipReview = matches.some(match => match.ownershipReview);
    }
    if (resolved.lookupIncomplete && resolved.state === 'new') resolved.state = 'unchecked';
    return resolved;
  }
  let galacticDiagnosticSequence=0;
  const galacticDiagnosticPrefix=(global.crypto?.randomUUID?.().replaceAll('-','')??Math.random().toString(16).slice(2).padEnd(12,'0')).slice(0,12);
  const galacticDiagnosticNow=()=>Number.isFinite(global.performance?.timeOrigin)?global.performance.timeOrigin+global.performance.now():Date.now();
  async function sendGalacticMatch(send,request){
    if(request.type!=='MATCH_ITEMS')return send(request);
    const id='lookup-'+galacticDiagnosticPrefix+'-'+String(++galacticDiagnosticSequence).padStart(3,'0');
    const response=await send({...request,diagnosticLookupId:id,diagnosticSentEpochMs:galacticDiagnosticNow()});
    const callback=galacticDiagnosticNow();
    if(response?.performance?.id===id){try{Promise.resolve(send({type:'MATCH_ITEMS_DIAGNOSTIC_CALLBACK',apiVersion:1,diagnosticLookupId:id,diagnosticCallbackEpochMs:callback})).catch(()=>{});}catch{}}
    return response;
  }
  async function queryGalacticItems(requests, send, timeoutMs = GALACTIC_REQUEST_TIMEOUT_MS, { apiVersion = 1 } = {}) {
    const version = apiVersion === 2 ? 2 : 1;
    const results=new Map(),failed=new Set(),failures=new Set();
    const record=row=>row&&typeof row==='object'&&['steam','gog','epic','amazon-games','audible','kindle','amazon-video','fandango-at-home','kobo','manning','fanatical','humble','nintendo','playstation','xbox'].includes(row.provider)&&typeof row.title==='string'&&row.title.trim()&&row.title.length<=500&&['owned','claimed','unknown','subscription','rental','borrowed','returned','revoked','expired'].includes(row.ownership)&&(row.relationship===undefined||['same-work','same-edition','contains'].includes(row.relationship));
    const entries=value=>Array.isArray(value)&&value.length<=2000&&value.every(entry=>entry&&typeof entry.series==='string'&&typeof entry.number==='string'&&Array.isArray(entry.evidence??[])&&(entry.evidence??[]).every(record));
    for(const batch of galacticBatches(requests)){
      let timer,reason='Connection unavailable';
      try{
        const response=await Promise.race([send({type:'MATCH_ITEMS',apiVersion:version,items:batch}),new Promise((_,reject)=>{timer=setTimeout(()=>{reason=`Connection timed out after ${timeoutMs/1000} seconds; retry the checks`;reject(Error('timeout'));},timeoutMs);})]);
        if(response?.ok!==true){reason='API response rejected';throw Error(reason);}if(response.apiVersion!==version){reason='Incompatible API version';throw Error(reason);}if(!Array.isArray(response.results)||response.results.length>batch.length){reason='Invalid match response';throw Error(reason);}
        for(const request of batch){
          const rows=response.results.filter(row=>row?.requestId===request.requestId),row=rows[0];
          if(version===2&&rows.length===1&&row.status==='error'){
            failed.add(request.requestId);failures.add(typeof row.error==='string'&&row.error?row.error:'Item match error');
            continue;
          }
          const valid=rows.length===1&&['matches','possibleMatches','partialMatches'].every(field=>(field!=='matches'&&row[field]===undefined)||Array.isArray(row[field])&&row[field].length<=10000&&row[field].every(record))&&(!row.coverage||Number.isSafeInteger(row.coverage.total)&&Number.isSafeInteger(row.coverage.owned)&&row.coverage.total>=0&&row.coverage.owned>=0&&row.coverage.owned<=row.coverage.total&&typeof row.coverage.complete==='boolean'&&typeof row.coverage.scopeUncertain==='boolean'&&['covered','possibleCovered','missing'].every(field=>entries(row.coverage[field])));
          if(!valid){failed.add(request.requestId);failures.add('Missing or invalid item response');}else results.set(request.requestId,row);
        }
      }catch{batch.forEach(request=>failed.add(request.requestId));failures.add(reason);}finally{clearTimeout(timer);}
    }
    return {results,failed,failures,apiVersion:version};
  }

  // How many times something was bought, counted one way for Library rows, bundle badges and the
  // CSV catalog. Each order counts once per product, times the copies Fanatical lists in it; the same
  // order seen again (for example when it returns from Galactic Library) is the same purchase.
  // A record saved without an order reference counts once per bundle, as Humble Library counts
  // older imports without an order key. When such a record shares a bundle with a referenced order
  // it may be that order, so the total is the smallest possible (exact: false). Other stores'
  // ownership and promotional gifts are never library purchases, so they are never counted.
  // The individual purchases behind that count, each with its bundle name and purchase date, for the
  // CSV catalog. A quantity of two in one order is two entries.
  function purchaseList(items) {
    const ordered = new Map(), unordered = new Map(), bare = [];
    for (const item of items ?? []) {
      if (!item || typeof item !== 'object' || item.source && item.source !== 'fanatical') continue;
      const origins = Array.isArray(item.purchaseOrigins) ? item.purchaseOrigins : [];
      if (!origins.length) { if (item.sourceItemId && (item.bundle?.sourceItemId || item.bundle?.title)) bare.push({ name: String(item.bundle?.title ?? ''), date: item.purchaseDate ?? null }); continue; }
      for (const origin of origins) {
        const copies = Number.isSafeInteger(origin?.quantity) && origin.quantity > 0 ? origin.quantity : 1;
        const bundle = String(origin?.bundle?.sourceItemId || origin?.bundle?.title || '').toLowerCase();
        const entry = { name: String(origin?.bundle?.title ?? ''), date: origin?.purchaseDate ?? (origins.length === 1 ? item.purchaseDate : null) ?? null, copies };
        const map = typeof origin?.purchaseRef === 'string' && origin.purchaseRef ? ordered : unordered;
        const key = JSON.stringify(map === ordered ? [origin.purchaseRef, bundle, item.sourceItemId ?? ''] : [bundle, item.sourceItemId ?? '']);
        if ((map.get(key)?.copies ?? 0) < copies) map.set(key, { ...entry, date: entry.date ?? map.get(key)?.date ?? null });
      }
    }
    const orderedBundles = new Set([...ordered.keys()].map(key => JSON.parse(key).slice(1).join('\u0000')));
    const expand = entries => entries.flatMap(({ name, date, copies }) => Array.from({ length: copies }, () => ({ name, date })));
    const separate = [...unordered].filter(([key]) => !orderedBundles.has(JSON.parse(key).join('\u0000'))).map(([, entry]) => entry);
    const purchases = [...expand([...ordered.values()]), ...expand(separate), ...bare];
    const max = purchases.length + expand([...unordered].filter(([key]) => orderedBundles.has(JSON.parse(key).join('\u0000'))).map(([, entry]) => entry)).length;
    return { purchases, exact: purchases.length === max, max };
  }
  // Separate purchases of one bundle, for the bundle page's Already purchased notice: one entry per verified
  // order (with its copies when bought in quantity). An earlier record without an order reference is listed when
  // no verified order of the bundle shares its date; one that does may be the same purchase, so the count is
  // then a minimum. Dates are kept as saved; undated purchases are listed, never dropped.
  function bundlePurchases(items, bundleId) {
    const orders = new Map(), loose = new Map();
    if (!bundleId) return { purchases: [], exact: true };
    for (const item of items ?? []) {
      if (!item || typeof item !== 'object' || item.source && item.source !== 'fanatical') continue;
      const origins = Array.isArray(item.purchaseOrigins) && item.purchaseOrigins.length ? item.purchaseOrigins : [{ bundle: item.bundle, purchaseDate: item.purchaseDate, quantity: 1 }];
      for (const origin of origins) {
        if (origin?.bundle?.sourceItemId !== bundleId) continue;
        const copies = Number.isSafeInteger(origin.quantity) && origin.quantity > 0 ? origin.quantity : 1, date = origin.purchaseDate ?? null;
        const map = typeof origin.purchaseRef === 'string' && origin.purchaseRef ? orders : loose, key = map === orders ? origin.purchaseRef : String(date);
        const previous = map.get(key);
        map.set(key, { date: date ?? previous?.date ?? null, copies: Math.max(copies, previous?.copies ?? 0) });
      }
    }
    const day = entry => Date.parse(entry.date);
    const dated = new Set([...orders.values()].map(entry => entry.date ? calendarDay(entry.date) : null));
    const separate = [...loose.values()].filter(entry => !orders.size || !dated.has(entry.date ? calendarDay(entry.date) : null));
    const purchases = [...orders.values(), ...separate].sort((a, b) => (Number.isFinite(day(a)) ? 0 : 1) - (Number.isFinite(day(b)) ? 0 : 1) || (day(a) || 0) - (day(b) || 0));
    return { purchases, exact: separate.length === loose.size };
  }
  function purchaseCount(items) {
    const { purchases, exact, max } = purchaseList(items);
    return exact ? { count: purchases.length, exact } : { count: purchases.length, max, exact };
  }
  const purchaseCountText = ({ count, exact }) => `${exact ? '' : 'at least '}${count.toLocaleString()} purchase${count === 1 ? '' : 's'}`;

  function overlayLabel(match) {
    if (match?.state === 'unchecked') return 'Check incomplete';
    if (match?.state === 'owned') {
      const label = global.FanaticalLibrary.presentation.status(match.offered||match.item||{},match);
      const { count } = purchaseCount(match.purchaseItems ?? []);
      return count > 1 ? `${label} \u00d7${count}` : label;
    }
    if (match?.state === 'owned-elsewhere') return 'Owned elsewhere';
    if (match?.state === 'partial') return `Partial (${match.owned}/${match.total})`;
    return match?.state === 'possible' ? (match.ownershipReview ? 'Check ownership' : 'Possible') : 'New';
  }

  function upsertBadge(card, productId, match, badgeHost = card, onInspect = null) {
    if (!card || !badgeHost || !productId || !global.document?.createElement) return null;
    // Fanatical's SPA can recycle a card node for a different product. Any
    // previous extension badge on that node is therefore stale, regardless
    // of its old product ID.
    for (const node of card.querySelectorAll?.('[data-fanatical-library-for]') ?? []) node.remove();
    const badge = global.document.createElement('button');
    badge.type = 'button';
    if (onInspect) {
      badge.addEventListener?.('click', event => { event.preventDefault(); event.stopPropagation(); onInspect(); });
      badge.addEventListener?.('keydown', event => { if (['Enter', ' '].includes(event.key)) event.stopPropagation(); });
    }
    badge.dataset.fanaticalLibraryFor = productId;
    const state = match?.state ?? 'new';
    const statusClasses = ['owned', 'owned-elsewhere', 'partial', 'possible', 'new', 'unchecked'];
    for (const node of [card, ...(card.querySelectorAll?.('.fanatical-library-badge-host') ?? [])]) {
      for (const name of statusClasses) node.classList?.remove(`fanatical-library-card-${name}`, `fanatical-library-${name}-item`);
      node.classList?.remove('fanatical-library-badge-host');
      if (node !== card) { delete node.dataset?.fanaticalLibraryBadge; node.removeAttribute?.('title'); }
    }
    card.classList?.add(`fanatical-library-card-${state}`, `fanatical-library-${state}-item`);
    badgeHost.classList?.add('fanatical-library-badge-host');
    if (card.dataset) card.dataset.fanaticalLibraryBadge = state === 'partial' ? `${match.owned}/${match.total} Owned` : overlayLabel(match);
    card.title = global.FanaticalLibrary.presentation.tooltip(match?.offered || {}, match || {state:'new'});
    badge.className = `fanatical-library-${state}-badge`;
    badge.textContent = overlayLabel(match);
    badge.setAttribute?.('aria-label', `Fanatical Library: ${badge.textContent}`);
    badgeHost.append(badge);
    return badge;
  }

  function unitLabel(entry) {
    return `${entry.series}${entry.run ? ` (${entry.run})` : ''} ${entry.unitType} ${entry.number}${entry.language ? ` [${entry.language}]` : ''}`;
  }
  function explanationLines(match, lastImport = null) {
    const offered = match.offered || {};
    const lines = [`Offered: ${offered.title || 'Unknown title'}`, `Status: ${overlayLabel(match)}`, `Basis: ${match.reason || 'Not found in checked libraries'}`];
    const describe = (label, item) => {
      const data = bibliographicFields(item);
      const isbn = externalIds(item).isbn || (Array.isArray(item?.isbn) ? item.isbn.map(validIsbn).filter(Boolean).join(', ') : validIsbn(item?.isbn));
      if (isbn) data.isbn = isbn;
      const fields = Object.entries(data).map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(', ') : value}`);
      lines.push(`${label}: ${fields.join(' · ') || 'No bibliographic identity supplied'}`);
    };
    describe('Offered evidence', offered);
    if (offered.mediaType && !['game', 'book', 'audiobook'].includes(mediaType(offered.mediaType))&&!match.externalResult) lines.push(`Central lookup does not support ${offered.mediaType}; this offer uses local Fanatical evidence only.`);
    if(match.externalResult)lines.push('Local Fanatical purchases are the source authority. Central Fanatical copies are excluded from ownership elsewhere; rescan local orders if the snapshots disagree.');
    if(match.centralFanaticalIgnored)lines.push('A returned central Fanatical copy was kept for review only and supplied no owned contents.');
    if (match.lookupIncomplete) lines.push('Ownership check incomplete: Galactic Library could not complete this check. Local evidence is retained; this item may already be owned. A failed lookup is not proof of absence.');
    if (match.contentsLookupIncomplete) lines.push('Central contents coverage was not supplied; unit absence cannot be established from this lookup.');
    lines.push(`Fanatical last successful import: ${lastImport || 'unknown'}. Synced libraries may not cover the entire purchase history.`);
    if (match.localMatch?.reason && match.localMatch.reason !== match.reason) lines.push(`Local comparison: ${match.localMatch.reason}`);
    const records = [match.item, match.localMatch?.item, ...(match.historicalItems || []), ...(match.localMatch?.historicalItems || []), ...(match.candidates || []), ...(match.localMatch?.candidates || []), ...(match.externalResult?.matches || []), ...(match.externalResult?.possibleMatches || []), ...(match.externalResult?.partialMatches || []),
      ...(match.coverage?.covered || []).flatMap(entry => entry.evidence || []), ...(match.coverage?.possibleCovered || []).flatMap(entry => entry.evidence || [])].filter(Boolean);
    const seen = new Set();
    for (const record of records) {
      const item = record.item || record; const provider = record.provider || 'fanatical';
      const key = `${provider}:${record.itemRef || item.sourceItemId || item.title}`;
      if (seen.has(key)) continue; seen.add(key);
      if (item.historical) lines.push("Historical purchase: previously recorded in this profile; not observed in the current snapshot. Current access needs review.");
      lines.push(`Library item: ${item.title || 'Unnamed record'} · ${provider} · ${record.ownership || 'purchased locally'}`);
      describe('Library evidence', record.evidence ? record.evidence : item);
      const conflicts = identityConflicts(offered, record.evidence ? { ...record.evidence, title: item.title } : item, true);
      if (conflicts.length) lines.push(`Differences: ${conflicts.join('; ')}`);
      lines.push(`Relationship: ${record.relationship || 'local product/edition comparison'} · ${record.reason || match.localMatch?.reason || 'Local purchase assertion'}`);
      if (typeof record.confidence === 'number' && Number.isFinite(record.confidence)) lines.push(`Confidence rule score: ${record.confidence}; this is not a calibrated probability.`);
      lines.push(`Source: ${record.evidence?.source || 'Fanatical purchase import'} · observed ${record.evidence?.checkedAt || 'unknown'} · contents verified ${record.verifiedAt || 'unknown'}`);
      if (item.purchaseDate) lines.push(`Purchase date: ${item.purchaseDate}`);
      if (item.bundle?.title) lines.push(`Purchased bundle: ${item.bundle.title}`);
      if(item.purchaseOrigins?.length){for(const origin of item.purchaseOrigins.slice(0,100))lines.push(`Purchase origin: ${origin.bundle?.title||'Unknown bundle'}; ${origin.purchaseDate||'date unknown'}; quantity ${origin.quantity||1}${origin.purchaseRef?'':' (legacy provenance)'}.`);if(item.purchaseOrigins.length>100)lines.push(`${item.purchaseOrigins.length-100} more origins retained in backup.`);}
    }
    if (match.coverage?.total) {
      lines.push(`Contents: ${match.coverage.owned}/${match.coverage.total} full units covered.`);
      lines.push(match.coverage.contentsComplete ? 'Explicit contents describe the full offered content; this does not identify the physical/digital edition.' : 'Comparison targets do not establish the whole edition or its extras.');
      if (match.coverage.scopeUncertain) lines.push('Run/language or contents scope needs confirmation.');
      for (const [label, entries] of [['Covered', match.coverage.covered], ['Possible coverage', match.coverage.possibleCovered], ['Not confirmed covered', match.coverage.missing]]) {
        if (entries.length) lines.push(`${label}: ${entries.slice(0, 100).map(unitLabel).join('; ')}${entries.length > 100 ? `; ${entries.length - 100} more` : ''}`);
      }
    }
    for (const component of match.componentMatches || []) lines.push(`Component: ${component.offered?.title || 'Unknown'} · ${overlayLabel(component)} · ${component.reason || 'No matching evidence'}`);
    return lines;
  }

  function centralReviewUrl(id) {
    return /^[a-p]{32}$/u.test(String(id || '')) ? `chrome://extensions/?options=${id}` : null;
  }

  function bundleContents(parsed, matches) {
    const covered = new Map(); const uncertain = new Map(); const additional = new Map(); const perProduct = new Map();
    let noContentsProducts = 0; let incompleteProducts = 0;
    const rows = parsed.products.map((product, index) => ({ product, match: matches[index], target: offerContents(product) }));
    for (const { product, match, target } of rows) {
      for (const entry of match.coverage?.covered || []) covered.set(contentKey(entry), entry);
      // Exact product ownership can verify explicit catalog contents. Title
      // ranges alone cannot assert that a collection contains those units.
      if (['owned', 'owned-elsewhere'].includes(match.state) && product.contents?.length && !target.uncertain) {
        for (const entry of target.entries) if (entry.completeness === 'full' && entry.run && entry.language) covered.set(contentKey(entry), entry);
      }
      for (const entry of match.coverage?.possibleCovered || []) uncertain.set(contentKey(entry), entry);
    }
    for (const { product, match, target } of rows) {
      const available = parsed.kind !== 'pick-mix' || product.availability?.regionAvailable !== false && product.availability?.soldOut !== true && product.availability?.storeVisible !== false;
      if (!available) continue;
      if (!target.entries.length) { noContentsProducts++; continue; }
      if (match.lookupIncomplete || match.contentsLookupIncomplete || match.state === 'unchecked' || target.uncertain) incompleteProducts++;
      const units = new Set();
      for (const entry of target.entries) {
        if (entry.completeness !== 'full' || covered.has(contentKey(entry))) continue;
        const id = contentKey(entry);
        if (match.lookupIncomplete || match.contentsLookupIncomplete || match.state === 'unchecked' || target.uncertain || !entry.run || !entry.language || uncertain.has(id)) uncertain.set(id, entry);
        else if (!['owned', 'owned-elsewhere'].includes(match.state)) { additional.set(id, entry); units.add(id); }
        else uncertain.set(id, entry);
      }
      const existing = perProduct.get(product.sourceItemId) || new Set();
      for (const id of units) existing.add(id); perProduct.set(product.sourceItemId, existing);
    }
    for (const id of covered.keys()) { uncertain.delete(id); additional.delete(id); }
    for (const id of uncertain.keys()) additional.delete(id);
    const totals = new Set();
    const tiers = parsed.kind === 'standard' ? parsed.groups.map(group => {
      const raw = group.price?.USD; const price = (typeof raw === 'number' || typeof raw === 'string' && raw.trim()) && Number.isFinite(Number(raw)) && Number(raw) >= 0 ? Number(raw) : null;
      return { group, price };
    }).sort((left, right) => (left.price ?? Infinity) - (right.price ?? Infinity)).map(({ group, price }) => {
      for (const product of group.products) for (const id of perProduct.get(product.sourceItemId) || []) if (additional.has(id)) totals.add(id);
      return { price, additional: totals.size };
    }) : [];
    return { additional: [...additional.values()], covered: [...covered.values()], uncertain: [...uncertain.values()], noContentsProducts, incompleteProducts, tiers };
  }

  function readingUnit(entry, source, title) {
    // Analysis only: do not reinterpret catalog metadata or ownership badges.
    const labelled=source==='Title-derived comparison targets' && /\b(annual|special)\s+(?:#|issues?\s*)\d/iu.exec(title||'');
    return labelled?{...entry,unitType:labelled[1].toLowerCase(),series:entry.series.replace(/\s+(annual|special)$/iu,'')}:entry;
  }
  function readingTargets(products) {
    const groups = new Map(); let unknownScope = 0; let budget = 20000; let limited = false;
    for (const item of products) {
      if(item.mediaType && mediaType(item.mediaType)!=='book')continue;
      const target = offerContents(item);
      for (const original of target.entries) {
        const entry=readingUnit(original,target.source,item.title);
        if (entry.completeness !== 'full') continue;
        if (!entry.run || !entry.language || target.uncertain) { unknownScope++; continue; }
        const id = JSON.stringify([scopeKey(entry.series), scopeKey(entry.run), entry.unitType, scopeKey(entry.language)]);
        const group = groups.get(id) || { ...entry, offered: new Map() }; group.offered.set(contentKey(entry), entry); groups.set(id, group);
      }
    }
    const queries = [];
    for (const group of groups.values()) {
      if (budget <= 0 || queries.length >= 100) { limited = true; break; }
      const offered = [...group.offered.values()]; let entries = offered;
      const numbers = offered.map(entry => Number(entry.number)).filter(Number.isFinite);
      const first = Math.ceil(numbers.reduce((value, number) => Math.min(value, number), Infinity)); const last = Math.floor(numbers.reduce((value, number) => Math.max(value, number), -Infinity));
      let bounded = false;
      if (['issue', 'volume'].includes(group.unitType) && numbers.length === offered.length && last >= first) {
        if (last - first < 2000 && last - first < budget) {
          const template = offered[0];
          entries = [...new Map([...offered, ...Array.from({ length: last - first + 1 }, (_, index) => ({ ...template, number: String(first + index) }))].map(entry => [contentKey(entry), entry])).values()];
        } else bounded = true;
      }
      if (entries.length > Math.min(2000, budget)) { entries = entries.slice(0, Math.min(2000, budget)); bounded = true; }
      budget -= entries.length; limited ||= bounded;
      queries.push({ entries, offeredKeys: new Set(group.offered.keys()), bounded,
        item: { sourceItemId: `reading-${queries.length + 1}`, title: `${group.series} reading coverage`.slice(0, 500), mediaType: 'book', series: group.series, run: group.run, language: group.language, contents: entries, contentsComplete: false },
        label: `${group.series} (${group.run}) · ${group.unitType} · ${group.language}` });
    }
    return { queries, unknownScope, limited };
  }
  function readingCoverage(targets, local, lookup, centralEnabled = false) {
    const readingLocal=local.map(entry=>{
      const record=entry.evidence?.find(record=>record.provider==='fanatical'&&record.reason==='Title-derived comparison targets');
      return record?readingUnit(entry,record.reason,record.title):entry;
    });
    return targets.queries.map(query => {
      const result = lookup(query.item);
      return { ...query, coverage: coverageFor({ entries: query.entries, complete: false, uncertain: false }, readingLocal, result),
        lookupIncomplete: centralEnabled && !result?.coverage, externalResult: result, offered: query.item };
    });
  }

  function editionContentsEvidence(matches) {
    const entries = [];
    for (const match of matches) {
      if (match.state !== 'owned-elsewhere' || !match.offered?.contents?.length) continue;
      const source = match.item;
      if (!source || !permanent(source) || ['contains', 'same-work'].includes(source.relationship)) continue;
      const target = offerContents(match.offered);
      if (target.uncertain) continue;
      for (const entry of target.entries) if (entry.completeness === 'full') entries.push({ ...entry, evidence: [{ ...source, relationship: 'contains',
        reason: 'Confirmed offered edition plus explicit Fanatical catalog contents', evidence: { ...source.evidence, source: `${source.evidence?.source || source.provider}; explicit Fanatical catalog contents` } }] });
    }
    return entries;
  }

  function centralReminders(matches, now = Date.now()) {
    const reminders = []; const seen = new Set();
    const add = (record, type, text) => {
      const id = `${record.provider}:${record.itemRef || record.title}:${type}`;
      if (seen.has(id)) return; seen.add(id);
      reminders.push({ type, title: record.title || 'Unnamed central item', provider: record.provider || 'central library', text });
    };
    for (const match of matches) {
      const result = match.externalResult;
      if (!result) continue;
      const records = [...(result.matches || []), ...(result.possibleMatches || []), ...(result.partialMatches || []), ...(match.coverage?.covered || []).flatMap(entry => entry.evidence || []), ...(match.coverage?.possibleCovered || []).flatMap(entry => entry.evidence || [])];
      for (const record of records) {
        if (record.provider === 'fanatical') continue;
        if (!permanent(record) && !['owned', 'owned-elsewhere'].includes(match.state)) add(record, 'ownership', `${record.ownership || 'unknown'} ownership${['rental', 'borrowed', 'subscription'].includes(record.ownership) ? '; temporary access does not establish permanent ownership. Expiry dates are unavailable here.' : '; confirm purchase or permanent claim in Galactic Library.'}`);
        const observed = Date.parse(record.evidence?.checkedAt || '');
        const reviewed = Date.parse(record.verifiedAt || '');
        if (!Number.isFinite(observed)) add(record, 'freshness', 'Observation date unavailable; check provider sync and ownership evidence in Galactic Library.');
        else if (now - observed > 30 * 86400000) add(record, 'freshness', `Last observed ${record.evidence.checkedAt}; refresh provider sync. Age does not revoke a recorded permanent purchase.`);
        if (Number.isFinite(reviewed) && now - reviewed > 30 * 86400000) add(record, 'contents', `Contents reviewed ${record.verifiedAt}; review edition/contents if the offer differs.`);
      }
      if (match.coverage?.possibleCovered.length) reminders.push({ type: 'scope', title: match.offered?.title, provider: 'Galactic Library', text: 'Possible coverage needs run/language confirmation; review its contents scope.' });
      if (match.contentsLookupIncomplete) reminders.push({ type: 'coverage', title: match.offered?.title, provider: 'Galactic Library', text: 'Central contents coverage was not supplied. Refresh or update the paired library before treating units as absent.' });
    }
    return reminders;
  }

  async function companionCall(send,message,timeoutMs=GALACTIC_REQUEST_TIMEOUT_MS){
    let timer;try{const response=await Promise.race([send(message),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Connection timed out.')),timeoutMs);})]);if(response?.ok!==true)throw Error('Galactic Library rejected the request. Check pairing permission.');if(response.apiVersion!==1)throw Error('Incompatible Galactic Library API version.');return response;}catch(error){if(['Connection timed out.','Galactic Library rejected the request. Check pairing permission.','Incompatible Galactic Library API version.'].includes(error.message))throw error;throw Error('Galactic Library connection unavailable.');}finally{clearTimeout(timer);}
  }
  async function galacticCapabilities(send){
    const status=await companionCall(send,{type:'GET_STATUS'});if(status.ready===false)throw Error('Galactic Library is not ready.');const caps=status.capabilities;
    const apiVersions=Array.isArray(status.apiVersions)?status.apiVersions.filter(v=>Number.isInteger(v)&&v>=1):[1];
    return {
      advertised:Boolean(caps&&typeof caps==='object'),
      apiVersions,
      matchApiVersion:apiVersions.includes(2)?2:1,
      mediaTypes:Array.isArray(caps?.mediaTypes)?caps.mediaTypes.filter(type=>['game','book','audiobook','software'].includes(type)):[],
      identifiers:Array.isArray(caps?.identifiers)?caps.identifiers.filter(id=>typeof id==='string'):[],
      perItemErrors:caps?.perItemErrors===true,
      separatedEntitlement:caps?.separatedEntitlement===true,
      reviewedContents:caps?.reviewedContents===true,
      entitlementReminders:caps?.entitlementReminders===true
    };
  }
  async function testGalacticLink(send){const ping=await companionCall(send,{type:'PING'}),capabilities=await galacticCapabilities(send);return {appVersion:typeof ping.appVersion==='string'?ping.appVersion.slice(0,40):'',...capabilities};}

  async function loadCentralReminders(send,{provider='fanatical',offset=0,limit=50}={}){
    const providers=['steam','gog','epic','amazon-games','audible','kindle','amazon-video','fandango-at-home','kobo','manning','fanatical','humble','nintendo','playstation','xbox'];
    if(provider!==undefined&&provider!==''&&!providers.includes(provider)||!Number.isSafeInteger(offset)||offset<0||offset>1000000||!Number.isSafeInteger(limit)||limit<1||limit>200)throw Error('Invalid reminder page or provider.');
    const caps=await galacticCapabilities(send);if(!caps.entitlementReminders)throw Error('This Galactic Library version does not advertise entitlement reminders.');
    const response=await companionCall(send,{type:'GET_REMINDERS',apiVersion:1,offset,limit,...(provider?{provider}:{})});
    const invalid=()=>{throw Error('Galactic Library returned an invalid reminder page.');};
    if(!Number.isSafeInteger(response.total)||response.total<0||response.total>10000000||!Array.isArray(response.reminders)||response.reminders.length!==Math.max(0,Math.min(limit,response.total-offset))||response.nextOffset!==(offset+limit<response.total?offset+limit:null)||response.nextOffset!==null&&response.nextOffset>1000000)invalid();
    const seen=new Set(),safeText=(value,max)=>typeof value==='string'&&value.trim()&&value.length<=max;
    const reminders=response.reminders.map(row=>{
      if(!row||!safeText(row.reminderRef,256)||!safeText(row.itemRef,256)||!safeText(row.title,500)||seen.has(row.reminderRef)||!providers.includes(row.provider)||provider&&row.provider!==provider||!['game','game-addon','software','audiobook','book','movie','tv','unknown'].includes(row.mediaType)||!['activation','key-expiry','key-unavailable','access-expiry','temporary-access'].includes(row.kind)||!['information','due-soon','attention'].includes(row.severity))invalid();
      if(row.dueAt!==null&&(typeof row.dueAt!=='string'||!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(row.dueAt)||!Number.isFinite(Date.parse(row.dueAt))||new Date(row.dueAt).toISOString().slice(0,10)!==row.dueAt.slice(0,10)))invalid();
      if(['key-expiry','access-expiry'].includes(row.kind)&&row.dueAt===null)invalid();
      if(row.keyStatus!==undefined||row.keyCheckedAt!==undefined){if(!['unknown','unrevealed'].includes(row.keyStatus)||typeof row.keyCheckedAt!=='string'||!Number.isFinite(Date.parse(row.keyCheckedAt)))invalid();}
      seen.add(row.reminderRef);return {reminderRef:row.reminderRef,itemRef:row.itemRef,title:row.title,provider:row.provider,mediaType:row.mediaType,kind:row.kind,dueAt:row.dueAt,severity:row.severity,...(row.keyStatus!==undefined?{keyStatus:row.keyStatus,keyCheckedAt:row.keyCheckedAt}:{}),...(row.source==='humble-companion'?{source:'humble-companion',reviewAvailable:false}:{})};
    });return {total:response.total,nextOffset:response.nextOffset,reminders};
  }

  // Store identities stay separate from user-saved pairing configuration.
  const COMPANION_IDENTITIES=Object.freeze({
    hb:Object.freeze({name:'Humble Comic Library',chrome:'bjjpfofmcmiipeghcbhdfjedpldmkcii',firefox:'humble-comic-library@galactichamster.com'}),
    gl:Object.freeze({name:'Galactic Library',chrome:'pdknncacndkicpogbebdfanniibnnpic',firefox:'galactic-library@galactichamster.com'}),
    fan:Object.freeze({name:'Fanatical Library',chrome:'ieoobffekgbfjfoiheejkfihneooiadb',firefox:'fanatical-library@galactichamster.com'})
  });
  function companionBrowser(runtime=globalThis.chrome?.runtime){return runtime?.getURL?.('').startsWith('moz-extension:')||runtime?.getManifest?.().browser_specific_settings?.gecko?'firefox':'chrome';}
  function builtinGalacticId(runtime=globalThis.chrome?.runtime){return COMPANION_IDENTITIES.gl[companionBrowser(runtime)];}
  function resolveGalacticId(saved,runtime=globalThis.chrome?.runtime){return String(saved??'').trim()||builtinGalacticId(runtime);}
  // A routing ID is not a participating connection. Only the browser's
  // specific no-receiver result or GL's explicit permission denial opts out;
  // timeouts, malformed replies and other transport errors remain failures.
  function galacticPermissionDenied(response) { return response?.ok===false && response.error==='This extension is not allowed to use the Galactic Library API.'; }
  async function galacticAvailability(send) {
    let timer;
    try {
      const response = await Promise.race([send({type:'PING',apiVersion:1}), new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('Galactic Library did not respond within 30 seconds. It may be busy; retry the checks.')),30000);
      })]);
      if(galacticPermissionDenied(response))return {state:'unlinked'};
      if(response?.ok!==true || response.apiVersion!==1)return {state:'failed',error:response?.error || 'Galactic Library returned an incompatible availability response.'};
      return {state:'participating'};
    } catch(error) {
      if(/^Could not establish connection\. Receiving end does not exist\.?$/iu.test(error?.message??''))return {state:'unavailable'};
      return {state:'failed',error:error?.message || 'Galactic Library availability could not be checked.'};
    } finally { clearTimeout(timer); }
  }
  function trustedGalacticSender(senderId,saved,runtime=globalThis.chrome?.runtime){return senderId===builtinGalacticId(runtime)||isExtensionId(saved)&&senderId===String(saved).trim();}
  function companionTargetProblem(id,runtime=globalThis.chrome?.runtime){
    const browser=companionBrowser(runtime);
    if(!isExtensionId(id))return 'Enter a valid Chrome extension ID or Firefox add-on ID.';
    if(browser==='chrome'&&!/^[a-p]{32}$/u.test(id))return 'This saved add-on ID is not a Chrome target. It is preserved; use a Chrome ID in Advanced settings.';
    // This is the sender manifest, not the receiver policy. Receiver restrictions
    // cannot be inferred locally; failed sends never prove the target is absent.
    return '';
  }

  function isExtensionId(value) {
    const id = String(value ?? '').trim();
    return /^\{[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\}$/iu.test(id) || /^[a-p]{32}$/u.test(id) || /^[a-z0-9](?:[a-z0-9._+-]*[a-z0-9])?@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/iu.test(id);
  }

  function standardTierCoverage(parsed, matches) {
    const confirmedNewIds = new Set(parsed.products.filter((_product, index) => matches[index]?.state === 'new').map((product) => product.sourceItemId));
    const priceFor = (group) => {
      const value = group.price?.USD;
      if ((typeof value !== 'number' && typeof value !== 'string') || (typeof value === 'string' && !value.trim())) return null;
      const price = Number(value);
      return Number.isFinite(price) && price >= 0 ? price : null;
    };
    const ordered = parsed.groups.map((group) => ({ group, price: priceFor(group) }))
      .sort((left, right) => (left.price ?? Infinity) - (right.price ?? Infinity));
    const coveredIds = new Set();
    const coveredNewIds = new Set();
    let recommendedPrice = null;
    const tiers = ordered.map(({ group, price }) => {
      for (const product of group.products) {
        coveredIds.add(product.sourceItemId);
        if (confirmedNewIds.has(product.sourceItemId)) coveredNewIds.add(product.sourceItemId);
      }
      // Tiers are cumulative. Stop at the cheapest priced tier covering the
      // complete confirmed-new set, not the last tier with any new products.
      if (recommendedPrice === null && price !== null && confirmedNewIds.size > 0 && coveredNewIds.size === confirmedNewIds.size) recommendedPrice = price;
      return { group, price, total: coveredIds.size, confirmedNew: coveredNewIds.size };
    });
    return { tiers, recommendedPrice };
  }

  function catalogueOffer(href, origin = 'https://www.fanatical.com') {
    let url;
    try { url = new URL(href, origin); } catch { return null; }
    if (url.origin !== origin) return null;
    const match = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(bundle|pick-and-mix)\/([a-z0-9-]+)\/?$/iu.exec(url.pathname);
    if (!match || (match[1] === 'bundle' && ['all', 'games', 'books', 'other', 'mystery'].includes(match[2].toLowerCase()))) return null;
    return { kind: match[1] === 'pick-and-mix' ? 'pick-mix' : 'standard', slug: match[2].toLowerCase() };
  }

  function cataloguePageKind(pathname) {
    const match = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?bundle(?:\/(all|games|books|other|mystery))?\/?$/iu.exec(String(pathname ?? ''));
    return match ? (match[1]?.toLowerCase() ?? 'main') : null;
  }

  function purchasedBundleSlugs(items) {
    const bundles = new Map();
    for(const item of Array.isArray(items)?items:[]){
      if(item?.source!=='fanatical')continue;
      for(const origin of item.purchaseOrigins?.length?item.purchaseOrigins:[item]){
        const bundle=origin.bundle,slug=String(bundle?.slug??'').trim().toLowerCase();if(!/^[a-z0-9-]+$/u.test(slug)||!bundle?.sourceItemId)continue;
        const previous=bundles.get(slug);if(!previous||Date.parse(origin.purchaseDate)>Date.parse(previous.purchaseDate))bundles.set(slug,{sourceItemId:String(bundle.sourceItemId),title:String(bundle.title??''),purchaseDate:origin.purchaseDate??null});
      }
    }
    return bundles;
  }

  function catalogueDaysLeft(value) {
    const text = String(value ?? '').replace(/\s+/gu, ' ').trim().toLowerCase();
    const days = /\b(\d+)\s*days?\s*left\b/u.exec(text);
    if (days) return Number(days[1]);
    const clock = /\b(?:(\d+)\s*d\s*:\s*)?(\d{1,2})\s*h\s*:\s*(\d{2})\s*m(?:\s*:\s*(\d{2})\s*s)?\b/u.exec(text);
    if (clock) {
      const [, dayPart, hourPart, minutePart, secondPart] = clock;
      return Number(dayPart ?? 0) + Number(hourPart) / 24 + Number(minutePart) / 1440 + Number(secondPart ?? 0) / 86400;
    }
    const hours = /\b(\d+)\s*hours?\s*left\b/u.exec(text);
    return hours ? Number(hours[1]) / 24 : null;
  }

  function formatScanSummary(summary = {}, options = {}) {
    const fullScan = options.fullScan ?? (summary.scanMode === 'full') ?? (options.mode === 'full') ?? false;
    const isFailed = summary.outcome === 'failed' || Boolean(summary.error);
    const isPartial = !isFailed && (
      summary.outcome === 'partial-extraction' ||
      summary.outcome === 'partial-discovery' ||
      summary.outcome === 'partial' ||
      Boolean(summary.recovery) ||
      Boolean(summary.unresolvedOrders)
    );

    let title = '';
    let detail = '';
    let library = '';

    if (summary.stopped === 'paused' || summary.stopped === 'cancelled') {
      // Stopping a scan never removes purchases: verified batches were saved as they finished.
      const saved = summary.fullScanPass?.verifiedOrders ?? summary.verifiedPurchasesSaved ?? 0;
      title = summary.stopped === 'paused' ? 'Full scan paused' : 'Full scan cancelled';
      detail = `${saved.toLocaleString()} order${saved === 1 ? '' : 's'} verified in this Full scan ${saved === 1 ? 'was' : 'were'} saved to your library.`;
      library = summary.stopped === 'paused'
        ? 'Continue full scan reads only the orders not yet verified. Earlier records were preserved.'
        : 'Its unfinished progress was discarded, so the next Full scan starts from the first order. No saved purchases were removed.';
    } else if (isFailed) {
      title = 'Import failed';
      const cat = summary.category ?? (
        /auth|sign.?in|session|401|403|denied/iu.test(summary.error ?? '') ? 'authentication'
        : /account|profile|mismatch|switch/iu.test(summary.error ?? '') ? 'scope'
        : /storage|quota|disk|save/iu.test(summary.error ?? '') ? 'storage'
        : /rate|cooldown|delay|limit/iu.test(summary.error ?? '') ? 'limit'
        : /network|unavailable|timeout|connect|503/iu.test(summary.error ?? '') ? 'unavailable'
        : 'shape'
      );

      switch (cat) {
        case 'authentication':
          detail = "Couldn't access your Fanatical purchases. Make sure you're signed in to Fanatical, then try again.";
          break;
        case 'scope':
          detail = "The signed-in account doesn't match your saved library. Check your active account, then try again.";
          break;
        case 'storage':
          detail = "Couldn't save your purchases locally. Check available browser storage, then try again.";
          break;
        case 'limit':
          detail = "Fanatical requested a temporary delay before checking more purchases. Please try again later.";
          break;
        case 'unavailable':
        case 'listing':
          detail = "Fanatical didn't respond or is currently unavailable. Check your connection, then try again.";
          break;
        default:
          detail = "Couldn't read purchase information from Fanatical. Please try again later.";
          break;
      }

      // A Full scan that stopped part-way has already saved the batches it verified.
      const progress = Number.isSafeInteger(summary.progressSaved) && summary.progressSaved > 0 ? summary.progressSaved : 0;
      library = progress
        ? `${progress.toLocaleString()} purchase${progress === 1 ? '' : 's'} checked before it stopped ${progress === 1 ? 'was' : 'were'} saved; earlier records were preserved. Use Continue full scan to read the rest.`
        : 'Your existing library was not changed.';
    } else if (isPartial) {
      title = fullScan ? 'Full import partially completed' : 'Quick update partially completed';
      const unresolved = summary.unresolvedOrders ?? summary.recovery?.failedOrders ?? 0;
      const listingIncomplete = Boolean(summary.listingIncomplete ?? summary.recovery?.listingIncomplete ?? (summary.outcome === 'partial-discovery'));
      const retryable = summary.retryable ?? (summary.retry !== 'none');

      const retrySuffix = retryable
        ? (unresolved === 1 && !listingIncomplete ? ' It will be retried on your next update.' : ' They will be retried on your next update.')
        : '';

      if (unresolved > 0 && listingIncomplete) {
        detail = `Couldn't check ${unresolved} purchase${unresolved === 1 ? '' : 's'} and part of your purchase list could not be reached.${retrySuffix}`;
      } else if (unresolved > 0) {
        detail = `Couldn't check ${unresolved} purchase${unresolved === 1 ? '' : 's'}.${retrySuffix}`;
      } else if (listingIncomplete) {
        detail = `Part of your purchase list couldn't be checked.${retryable ? ' It will be retried on your next update.' : ''}`;
      } else {
        detail = `Some purchase details couldn't be verified.${retryable ? ' They will be retried on your next update.' : ''}`;
      }
      // A partly readable purchase keeps the items that could be verified.
      const partlyRead = summary.partialPurchasesSaved ?? 0;
      if (partlyRead > 0) {
        detail += ` Items that could be verified from ${partlyRead === 1 ? 'a partly readable purchase were' : `${partlyRead} partly readable purchases were`} saved.`;
      }

      const saved = summary.verifiedPurchasesSaved ?? summary.ordersScanned ?? 0;
      const added = summary.addedProducts ?? summary.addedItems ?? (Array.isArray(summary.items) ? summary.items.length : 0);
      const total = summary.ownedLeafProducts ?? summary.totalItems ?? summary.itemCount;

      let activity = '';
      if (saved > 0 && added > 0) {
        activity = `Saved ${saved} purchase${saved === 1 ? '' : 's'} and added ${added} item${added === 1 ? '' : 's'}.`;
      } else if (saved > 0 && added === 0) {
        activity = `Saved ${saved} purchase${saved === 1 ? '' : 's'}. No new items found.`;
      } else if (saved === 0 && added > 0) {
        activity = `Added ${added} new item${added === 1 ? '' : 's'}.`;
      } else if (partlyRead > 0) {
        activity = 'No new items found.';
      } else {
        activity = 'No purchases were saved.';
      }

      let libraryStatus = '';
      if (Number.isSafeInteger(total)) {
        libraryStatus = `Your library now contains ${total} item${total === 1 ? '' : 's'}. Earlier records were preserved.`;
      } else {
        libraryStatus = 'Earlier records were preserved.';
      }

      library = `${activity} ${libraryStatus}`;
    } else {
      title = fullScan ? 'Full import completed' : 'Quick update completed';
      const checked = summary.ordersScanned ?? 0;
      const added = summary.addedProducts ?? summary.addedItems ?? (Array.isArray(summary.items) ? summary.items.length : 0);
      const total = summary.ownedLeafProducts ?? summary.totalItems ?? summary.itemCount ?? 0;

      if (added > 0) {
        if (checked === 0) {
          detail = `No purchases needed checking. Imported ${added} new item${added === 1 ? '' : 's'}.`;
        } else {
          detail = `Checked ${checked} purchase${checked === 1 ? '' : 's'}. Imported ${added} new item${added === 1 ? '' : 's'}.`;
        }
      } else {
        if (checked === 0) {
          detail = fullScan ? 'No purchases found in your account.' : 'No purchases needed checking. No new items found.';
        } else {
          detail = `Checked ${checked} purchase${checked === 1 ? '' : 's'}. No new items found.`;
        }
      }

      library = `${total} item${total === 1 ? '' : 's'} in your library.`;
    }

    const lines = [title, detail, library].filter(Boolean);
    const text = lines.join('\n\n');
    const htmlLines = [`<strong>${title}</strong>`, detail, library].filter(Boolean);
    const html = htmlLines.join('\n\n');

    return {
      title,
      detail,
      library,
      text,
      html,
      toString() { return text; }
    };
  }
  function purchaseImportScope(summary) {
    const purchases = count => `${count} purchase${count === 1 ? '' : 's'}`;
    if (summary.scanMode === 'full') return `Rescanned ${purchases(summary.ordersScanned)}; current snapshot rebuilt`;
    const parts = [summary.ordersScanned === 0 ? 'No new purchases'
      : summary.scanHistoryMissing ? `Rechecked ${purchases(summary.ordersScanned)} because saved scan history was unavailable`
      : `Checked ${purchases(summary.ordersScanned)}`];
    if (summary.ordersScanned === 0) parts.push('no purchase details to check');
    if (summary.ordersSkipped) parts.push(`skipped ${summary.ordersSkipped} unchanged purchase${summary.ordersSkipped === 1 ? '' : 's'}`);
    return parts.join('; ');
  }

  function purchaseImportProgress(progress) {
    if (!progress || typeof progress !== 'object') return null;
    if(progress.phase==='activity'){
      const p=purchaseActivity(progress);if(!p)return null;
      if(p.stage==='listing')return `Reading purchase pages: ${p.pages} read; ${p.discovered} purchases found`;
      if(p.stage==='validating')return 'Checking acquired purchase information';
      return `${p.stage==='retry'?'Retrying a purchase request':'Reading purchase details'}: ${p.completed} of ${p.scheduled} checked; ${p.active} active${p.failed?`; ${p.failed} unreadable`:''}${p.retries?`; ${p.retries} retries`:''}`;
    }
    const count = (value, max = 100000) => Number.isSafeInteger(value) && value >= 0 && value <= max;
    if (progress.phase === 'list') return count(progress.page,1000) && progress.page > 0 ? `Loading your purchase list: page ${progress.page}\u2026` : null;
    if (progress.phase === 'retry') return [2,3].includes(progress.attempt) ? `Retrying a purchase request (attempt ${progress.attempt} of 3)\u2026` : null;
    if (!['plan','details'].includes(progress.phase) || !count(progress.total) || !count(progress.skipped)
      || typeof progress.fullScan !== 'boolean' || typeof progress.scanHistoryMissing !== 'boolean') return null;
    const purchases = `${progress.total} purchase${progress.total === 1 ? '' : 's'}`;
    if (progress.phase === 'plan') {
      if (progress.fullScan) return `Rescanning all ${purchases}\u2026`;
      if (!progress.total) return purchaseImportScope({ordersScanned:0,ordersSkipped:progress.skipped}) + '\u2026';
      const action = progress.scanHistoryMissing ? `Rechecking ${purchases} because saved scan history is unavailable`
        : `Found ${progress.total} new purchase${progress.total === 1 ? '' : 's'}`;
      return action + (progress.skipped ? `; skipped ${progress.skipped} unchanged purchase${progress.skipped === 1 ? '' : 's'}` : '') + '\u2026';
    }
    if (!count(progress.completed) || progress.completed < 1 || progress.completed > progress.total) return null;
    const action = progress.fullScan ? 'Rescanning all purchases'
      : progress.scanHistoryMissing ? 'Rechecking purchase history (saved scan history unavailable)' : 'Importing new purchases';
    return `${action}: purchase ${progress.completed} of ${progress.total}\u2026`;
  }

  function purchaseActivity(value){
    if(value?.phase!=='activity'||!['listing','details','retry','validating'].includes(value.stage))return null;
    const p={phase:'activity',stage:value.stage};
    for(const key of ['sequence','pages','discovered','scheduled','completed','failed','active','retries','validatedItems','elapsedMs']){
      const max=key==='elapsedMs'?Number.MAX_SAFE_INTEGER:key==='validatedItems'?500000:key==='retries'?300000:key==='sequence'?1000000:100000;
      if(!Number.isSafeInteger(value[key])||value[key]<0||value[key]>max)return null;p[key]=value[key];
    }
    if(p.completed>p.scheduled||p.failed>p.completed||p.active>3||p.completed+p.active>p.scheduled)return null;return p;
  }

  function normalizeSummaryPreferences(value={},strict=false) {
    const positions=['bottom-right','bottom-left','top-right','top-left'];
    if(strict&&(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['minimized','position'].includes(key))||Object.hasOwn(value,'minimized')&&typeof value.minimized!=='boolean'||Object.hasOwn(value,'position')&&!positions.includes(value.position)))throw new Error('Invalid bundle summary preferences.');
    return {minimized:value?.minimized===true,position:positions.includes(value?.position)?value.position:'bottom-right'};
  }

  async function storageSet(updates){const response=await chrome.runtime.sendMessage({type:'FANATICAL_STORE',operation:'patch',args:[updates]});if(!response?.ok)throw new Error(response?.error??'Settings storage is unavailable.');}
  // The calendar day (YYYY-MM-DD) shown for a purchase date, the same in Humble Library and Fanatical Library.
  // A date-only value is that day. A value saved as exactly midnight UTC carries no time of day (a date-only
  // source normalised when saved), so it is that UTC date. Any other timestamp is its day in this browser's
  // time zone. Saved values are never changed.
  function calendarDay(value) {
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value)) return value;
    const time = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
    if (!Number.isFinite(time)) return '';
    const d = new Date(time);
    if (time % 86400000 === 0) return d.toISOString().slice(0, 10);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  global.FanaticalLibrary = { calendarDay, bundlePurchases, purchaseCount, purchaseList, purchaseCountText, formatScanSummary, purchaseImportScope, purchaseImportProgress, purchaseActivity, normalizeSummaryPreferences, storageSet, normalizeTitle, titleKey, mediaType, compatibleMedia, trueKeys, externalIds, componentMetadata, validIsbn, bibliographicFields, scopeKey, numberKey, contentKey, contentsMetadata, plainProduct, parseBundle, isCompleteBundleCatalogue, isBundleOverlapProduct, classify, identityConflicts, offerContents, localContents, coverageFor, mergeGalactic, galacticRequestItems, galacticBatches, queryGalacticItems, sendGalacticMatch, flattenProducts, resolveProduct, overlayLabel, upsertBadge, unitLabel, explanationLines, centralReviewUrl, bundleContents, readingTargets, readingCoverage, editionContentsEvidence, centralReminders, loadCentralReminders, COMPANION_IDENTITIES, companionBrowser, builtinGalacticId, resolveGalacticId, galacticAvailability, galacticPermissionDenied, trustedGalacticSender, companionTargetProblem, companionCall, galacticCapabilities, testGalacticLink, isExtensionId, standardTierCoverage, catalogueOffer, cataloguePageKind, purchasedBundleSlugs, catalogueDaysLeft, isComicItem, mediaOverrideKey };
}(globalThis));

/* Account picker; all changes use the serialized writer. */
(function(global){
  function mount(host,{request,keys,onActiveChange=()=>{}}){
    if(!host?.ownerDocument)return {refresh:async()=>{}};
    const details=document.createElement('details');details.className='account-manager';
    details.innerHTML='<summary>Saved accounts</summary><p>Use a saved account to restore its library and scan history. Sign in to that website account separately; this selector does not change your login. Only the active account is used for ownership checks.</p><label>Saved account <select data-account-list></select></label><label><input type="checkbox" data-account-confirm> The website is signed in to the selected account</label><div class="account-actions"><button type="button" data-account-use>Use saved account</button></div><label>New nickname for selected account <input data-account-name maxlength="100" placeholder="e.g. personal"></label><div class="account-actions"><button type="button" data-account-rename>Rename account</button></div><p>Renaming changes only this local name. For a new website account, enter a new nickname in the purchase importer and use Rescan all purchases with Save a new account selected.</p><p data-account-status role="status" aria-live="polite"></p>';
    host.append(details);
    const list=details.querySelector('[data-account-list]'),confirmed=details.querySelector('[data-account-confirm]'),name=details.querySelector('[data-account-name]'),use=details.querySelector('[data-account-use]'),rename=details.querySelector('[data-account-rename]'),status=details.querySelector('[data-account-status]');
    let data={activeLabel:'',profiles:[]},active,revision=0,busy=false;
    const controls=()=>{list.disabled=confirmed.disabled=name.disabled=busy||!data.profiles.length;use.disabled=busy||!list.value||list.value===data.activeLabel;rename.disabled=busy||!data.profiles.some(profile=>profile.label===list.value);};
    async function refresh(){
      const generation=++revision;
      try{
        const next=await request('profiles');if(generation!==revision)return;
        const previous=active,selected=list.value;data=next;active=next.activeLabel;
        list.replaceChildren(...next.profiles.map(profile=>{const option=document.createElement('option');option.value=profile.label;option.textContent=(profile.label||'Default account')+(profile.active?' (active)':'')+' - '+profile.itemCount+' items';return option;}));
        list.value=previous===active&&next.profiles.some(profile=>profile.label===selected)?selected:active||next.profiles[0]?.label||'';
        if(previous!==active||name.value===''){name.value=list.value;confirmed.checked=false;}
        details.querySelector('summary').textContent='Saved accounts ('+next.profiles.length+')'+(data.profiles.some(profile=>profile.active)?' - active: '+(active||'Default account'):' - no saved account');
        controls();if(previous!==active)onActiveChange(active,previous);
      }catch(error){if(generation===revision)status.textContent='Could not load saved accounts: '+error.message;}
    }
    list.addEventListener('change',()=>{confirmed.checked=false;name.value=list.value;controls();});
    use.addEventListener('click',async()=>{
      if(!confirmed.checked){status.textContent='Confirm the website is signed in to the selected account first.';return;}
      const label=list.value;busy=true;controls();
      try{await request('selectProfile',{profileLabel:label,expectedActiveLabel:data.activeLabel,confirmed:true});await refresh();confirmed.checked=false;status.textContent='Using '+label+'. Its saved library is active; Import new purchases checks for changes without a mandatory full rescan.';}
      catch(error){status.textContent=error.message;await refresh();}finally{busy=false;controls();}
    });
    rename.addEventListener('click',async()=>{
      const label=list.value,next=name.value.trim();busy=true;controls();
      try{await request('renameProfile',{profileLabel:label,newLabel:next,expectedActiveLabel:data.activeLabel,confirmed:true});await refresh();list.value=next;name.value=next;confirmed.checked=false;status.textContent='Renamed '+(label||'Default account')+' to '+next+'. Purchases and scan history were kept; no scan was started.';}
      catch(error){status.textContent=error.message;await refresh();}finally{busy=false;controls();}
    });
    const onStorage=(changes,area)=>{if(area==='local'&&keys.some(key=>changes[key]))refresh();};
    chrome.storage.onChanged?.addListener(onStorage);
    refresh();return {refresh,destroy(){revision++;chrome.storage.onChanged?.removeListener?.(onStorage);}};
  }
  global.LibraryAccountProfiles={mount};
}(globalThis));

// BEGIN SHARED BUNDLE MATCH CONTEXT
// Canonical source: GalacticLibrary/shared/bundle-match-context.js.
// Vendored unchanged in HB/FAN; synchronize with sync-companion-bundle-context.mjs.
(function installBundleMatchContext(global) {
  'use strict';
  // A priority projection only. Inputs/authoritative matches are never mutated.
  // offers: [{id, productKey, titleKey, title, media, protected, settled,
  //            candidates:[{id, libraryKey, strength, protected, basis}]}]
  // libraryKey is an opaque provider-record reference or a local object identity;
  // titles/ownership must NEVER be used as a substitute for library identity.
  function automaticTitleCandidate(basis) {
    const reason=String(basis||'');
    if(/\breviewed\b|user-supplied|shared (?:work|identifier|isbn|steam)|\bcontains\b|\bcomponents?\b|\bcontents?\b|\bcoverage\b/iu.test(reason))return false;
    return /related (?:complete base title|main title|title|book presentation)|subtitle|parenthetical|titles differ by an article|one (?:book )?title is a shortened or qualified presentation/iu.test(reason);
  }

  // Display scope only: never canonical identity, contents or ownership evidence.
  function numberedScope(title) {
    const words={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,i:1,ii:2,iii:3,iv:4,v:5,vi:6,vii:7,viii:8,ix:9,x:10};
    const text=String(title||'').trim();
    const match=/^(.*?)\s*(?:(book|vol(?:ume)?\.?|issue|annual|special)\s+|(#)\s*)(\d+(?:\.\d+)?|\d+\/\d+|one|two|three|four|five|six|seven|eight|nine|ten|i|ii|iii|iv|v|vi|vii|viii|ix|x)\s*$/iu.exec(text);
    if(!match||!match[1].replace(/[:,-]\s*$/u,'').trim())return null;
    const type=match[3]?'issue':match[2].toLowerCase().replace(/\.$/u,'');
    return {stem:match[1].replace(/[:,-]\s*$/u,'').trim(),type,number:String(words[match[4].toLowerCase()]||match[4]),label:match[3]?'issue #'+match[4]:match[2]+' '+match[4]};
  }
  function relevance({offeredTitle,title,media,relationship,basis,strong=false,unit=''}) {
    if(strong)return 'direct';
    if(relationship==='contains')return 'contents';
    if(/\breviewed\b|user-supplied|shared work identity/iu.test(basis||''))return 'reviewed';
    if(media!=='book'&&media!=='audiobook')return 'related';
    if(/^Numbered series item related to this title; collection membership and completeness are unconfirmed\./u.test(basis||''))return 'numbered-series';
    const offered=numberedScope(offeredTitle),candidate=numberedScope(title);
    if(!offered&&candidate&&global.LibraryMatchingPolicy.presentationTitle(candidate.stem,media)===global.LibraryMatchingPolicy.presentationTitle(offeredTitle,media))return 'numbered-series';
    if(offered&&!candidate&&!unit)return 'generic-numbered';
    return 'related';
  }
  function order(candidates) {
    const priorities=['direct','contents','reviewed','numbered-series','related','generic-numbered'];
    return candidates.map((candidate,index)=>({candidate,index})).sort((a,b)=>{
      const rank=value=>{const index=priorities.indexOf(value.relevance);return index<0?priorities.indexOf('related'):index;};
      return rank(a.candidate)-rank(b.candidate)||a.index-b.index;
    }).map(row=>row.candidate.id);
  }

  function reconcile({complete=false,offers=[]}={}) {
    const safe=complete===true && offers.length>1 && offers.every(offer=>offer.settled===true && offer.id && offer.productKey && offer.titleKey && offer.media)
      && new Set(offers.map(offer=>offer.id)).size===offers.length;
    const strong=new Map();
    if(safe)for(const offer of offers){
      if(offer.protected)continue;
      for(const candidate of offer.candidates||[]){
        if(candidate.strength!=='strong'||candidate.libraryKey==null)continue;
        const anchors=strong.get(candidate.libraryKey)||new Map();anchors.set(offer.id,offer);strong.set(candidate.libraryKey,anchors);
      }
    }
    const results=new Map();
    for(const offer of offers){
      const primary=[],deferred=[];
      for(const candidate of offer.candidates||[]){
        const titles=safe && !offer.protected && candidate.strength==='weak' && !candidate.protected && automaticTitleCandidate(candidate.basis)
          ? [...(strong.get(candidate.libraryKey)?.values()||[])].filter(anchor=>anchor.id!==offer.id && anchor.media===offer.media && anchor.productKey!==offer.productKey && anchor.titleKey!==offer.titleKey).map(anchor=>anchor.title):[];
        const competingTitles=[...new Set(titles)].sort((a,b)=>a<b?-1:a>b?1:0);
        if(competingTitles.length)deferred.push({id:candidate.id,competingTitles});else primary.push(candidate.id);
      }
      const primaryIds=new Set(primary);
      const ordered=order((offer.candidates||[]).filter(candidate=>primaryIds.has(candidate.id)));
      results.set(offer.id,{primary:ordered,deferred});
    }
    return {complete:safe,results};
  }
  global.BundleMatchContext=Object.freeze({reconcile,numberedScope,relevance,order});
}(globalThis));
// END SHARED BUNDLE MATCH CONTEXT

/* Purchasing summary presentation only: consumes, never changes, match states. */
(function(global) {
  const providerName = value => ({steam:'Steam',gog:'GOG',epic:'Epic Games',humble:'Humble Bundle',fanatical:'Fanatical',kindle:'Kindle',kobo:'Kobo',audible:'Audible','amazon-games':'Amazon Games','amazon-video':'Amazon Video','fandango-at-home':'Fandango at Home',manning:'Manning',nintendo:'Nintendo',playstation:'PlayStation',xbox:'Xbox'}[value] || String(value || 'another library').replaceAll('-', ' ').replace(/^./u, c=>c.toUpperCase()));
  function records(match) {
    return [match.item,match.localMatch?.item,...(match.historicalItems||[]),...(match.candidates||[]),...(match.externalMatches||[]),...(match.externalPossibleMatches||[]),...(match.externalResult?.matches||[]),...(match.externalResult?.possibleMatches||[]),...(match.externalResult?.partialMatches||[])].flat(Infinity).filter(Boolean);
  }
  function row(item, match) {
    const state = match.state === 'elsewhere' ? 'owned-elsewhere' : match.state;
    const candidates = records(match);
    const related = [...new Set(candidates.map(record=>(record.item||record).title).filter(Boolean))];
    const providers = state==='owned-elsewhere' ? [...new Set(candidates.filter(record=>record.provider).map(record=>providerName(record.provider)))] : [];
    const owned=match.range?.owned ?? match.owned ?? match.coverage?.owned;
    const total=match.range?.total ?? match.total ?? match.coverage?.total;
    return {title:item.title,state,providers,relatedTitle:related[0]||'',relatedTitles:related,
      fraction:state==='partial'&&Number.isFinite(owned)&&Number.isFinite(total)?`${owned}/${total} owned`:'',
      why:['possible','partial','unchecked'].includes(state)||Boolean(match.lookupIncomplete && state!=='owned'||match.mappingConflicts),
      ownershipReview:Boolean(match.ownershipReview)};
  }
  function summary(rows) {
    const items=rows.map(({item,match})=>row(item,match));
    const counts=Object.fromEntries(['owned','owned-elsewhere','new','partial','possible','unchecked'].map(state=>[state,items.filter(item=>item.state===state).length]));
    return {counts,items,sections:Object.keys(counts).filter(state=>counts[state]>0)};
  }
  // Display adapters only. No result objects, ownership decisions or storage are modified.
  const localProvider = "fanatical";
  const permanentRecord = record => ['owned','claimed'].includes(record.ownership);
  function gamePurchase(item, match) {
    if (match.state !== 'owned' || (item.kind || item.mediaType || match.offered?.kind || match.offered?.mediaType) !== 'game') return false;
    return [match.localMatch?.item || match.item].flat(Infinity).filter(Boolean).some(record =>
      !record.historical && (record.source === localProvider || record.provider === localProvider
        || (record.provenance?.length ? record.provenance : [record]).some(origin => origin.source === localProvider || origin.entitlement === 'third-party-key')));
  }
  // Consume only exact candidates already accepted by the existing identity checks.
  // Another reseller purchase (including a synchronized copy) cannot prove platform ownership.
  function independentGameOwnership(record) {
    const evidence = record.evidence || {};
    return ['steam','gog','epic','amazon-games','nintendo','playstation','xbox'].includes(record.provider)
      && permanentRecord(record) && record.relationship === 'same-edition' && record.confidence === 1
      && (evidence.ownershipBasis !== 'user-assumed-owned' || ['owned','claimed'].includes(evidence.observedOwnership))
      && !['humble','fanatical','humble-purchase-library','fanatical-order-history'].includes(evidence.source)
      && !evidence.accessExpiresAt && !evidence.expiresAt && !record.expiresAt;
  }
  function status(item, match) {
    const state=match.state==='elsewhere'?'owned-elsewhere':match.state;
    if(state==='possible')return match.ownershipReview?'Check ownership':'Possible';
    if(state==='partial')return 'Partial';
    if(state==='unchecked')return 'Check incomplete';
    if(state==='owned-elsewhere')return 'Owned elsewhere';
    if(state==='owned'){
      if(gamePurchase(item,match))return match.independentOwnershipMatches?.some(independentGameOwnership)?'Owned':'Purchased';
      return localProvider==='humble' && [match.item].flat(Infinity).filter(Boolean).some(r=>(r.provenance?.length?r.provenance:[r]).some(p=>p.entitlement==='third-party-key')||r.kind==='game'&&r.source==='humble')?'Purchased':'Owned';
    }
    return 'New';
  }
  function access(record, local=false) {
    const evidence=record.evidence||{};
    if(record.historical)return 'Previously recorded — current access needs review';
    if(evidence.ownershipBasis==='user-assumed-owned')return 'Treated as owned by your preference';
    const origins=record.provenance?.length?record.provenance:[record];
    if(local && origins.some(p=>p.entitlement==='third-party-key'))return 'Purchased key — activation not confirmed';
    if(record.ownership==='subscription')return 'Subscription access';
    if(record.ownership==='borrowed')return 'Borrowed access';
    if(record.ownership==='rental')return 'Rental access';
    if(record.ownership==='unknown')return 'Ownership not confirmed';
    if(local && (record.source===localProvider || origins.some(origin=>origin.purchaseKey || origin.sourceBundle || origin.bundle?.title)))return 'Purchased';
    if(permanentRecord(record))return 'Owned';
    return local?'Marked as owned locally':'Ownership not confirmed';
  }
  function readableDate(value) {
    if(!value)return '';
    const date=new Date(value);
    return Number.isNaN(date.valueOf())?'':date.toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'});
  }
  const candidateFacts=new WeakMap(), bundlePriorities=new WeakMap();
  function candidateViews(item, match) {
    const entries=[], seenObjects=new Set(), seenRefs=new Set();
    const add=(values,local=false,confirmed=false,componentTitle='',exactResponse=false)=>{
      for(const wrapper of [values].flat(Infinity).filter(Boolean)){
        const record=wrapper.item||wrapper;
        if(!record.title || seenObjects.has(record))continue;
        const isLocal=local && (!record.provider || record.provider===localProvider) || !record.provider && (record.source===localProvider || Boolean(record.purchaseKey||record.sourceBundle||record.bundle));
        // Repeated references to the same response record are one card; distinct
        // accounts/access/provenance records are never merged by title.
        const ref=record.itemRef && JSON.stringify([record,wrapper.item?wrapper.reason:'']);
        if(ref && seenRefs.has(ref))continue;
        seenObjects.add(record);if(ref)seenRefs.add(ref);
        const provider=providerName(record.provider || (isLocal?localProvider:record.source||'another library'));
        const account=isLocal && (record.profileLabel||wrapper.profileLabel) ? String(record.profileLabel||wrapper.profileLabel):'';
        const basis=String(wrapper.reason||record.reason||'');
        const differences=global.FanaticalLibrary.identityConflicts(item,record,true);
        let uncertainty='';
        if(differences.some(x=>/ISBN/iu.test(x)))uncertainty='The ISBNs differ; check which edition you want.';
        else if(differences.some(x=>/language/iu.test(x)))uncertainty='The languages differ; check before buying.';
        else if(differences.some(x=>/author/iu.test(x)))uncertainty='The author details differ; check the title and edition.';
        else if(differences.some(x=>/issue|volume|run|series|unitType/iu.test(x)))uncertainty='The series, run or numbered contents differ; check the overlap.';
        else if(differences.some(x=>/revision|edition|package/iu.test(x)) || /revision|different edition|edition\/package|version wording/iu.test(basis))uncertainty='May be a different edition or version.';
        else if(/subtitle|article|related.*title/iu.test(basis))uncertainty='The titles differ; check whether they refer to the same work.';
        const sameEdition=record.relationship==='same-edition' || confirmed && isLocal;
        const contains=record.relationship==='contains';
        const label=access(record,isLocal);
        if(!uncertainty && !sameEdition && !contains && !confirmed)uncertainty='The relationship to this offer needs review.';
        const accessNote=record.historical?'This record was not observed in the latest completed import.':
          ['subscription','rental','borrowed'].includes(record.ownership)?'Permanent ownership is not confirmed.':record.ownership==='unknown'?'Confirm ownership before buying.':'';
        const origin=isLocal?(record.provenance?.[0]||record):{};
        const purchaseDate=readableDate(origin.purchasedAt||origin.purchaseDate||record.purchasedAt||record.purchaseDate);
        const bundle=origin.sourceBundle||origin.bundle?.title||record.sourceBundle||record.bundle?.title||'';
        const context=[bundle,purchaseDate?'Purchased '+purchaseDate:''].filter(Boolean).join(' · ');
        const annotations=[];
        if(!isLocal && record.provider===localProvider)annotations.push('Central copy; compare with this extension’s current purchases.');
        if(isLocal && record.provenance?.length>1)annotations.push('Additional purchase context is in Match details.');
        if(record.evidence?.ownershipBasis==='user-assumed-owned' && record.evidence.observedOwnership)annotations.push('Original access: '+access({ownership:record.evidence.observedOwnership}));
        if(record.evidence?.ownershipBasis==='dated-manual-confirmation')annotations.push('Your ownership review'+(readableDate(record.evidence.ownershipConfirmedAt)?' on '+readableDate(record.evidence.ownershipConfirmedAt):'')+'.');
        if(record.evidence?.availability==='not-observed-in-last-full-scan')annotations.push('Not observed in the latest full scan; current availability needs review.');
        if(['expired','unavailable'].includes(record.keyStatus||record.evidence?.keyStatus))annotations.push('Purchase recorded; key '+(record.keyStatus||record.evidence.keyStatus)+'.');
        const view={title:record.title,provider,account,access:label,heading:componentTitle?'Listed component':contains?'Included contents':sameEdition?'Same title found':isLocal && label.startsWith('Purchased')?'Possibly related purchase':'Library candidate',
          relationship:componentTitle?'Compared component: '+componentTitle+'.':contains?'Contains some of the compared contents.':sameEdition?'Matches this offer.':record.relationship==='same-work'?'Related work; edition is not confirmed.':'',uncertainty,accessNote,context,annotations};
        const localResult=match.localMatch||match;
        const localExact=isLocal && confirmed && localResult.state==='owned' && !localResult.range && !localResult.ownedReason && !localResult.componentMatches?.length
          && (localProvider==='humble'||/^exact (?:normalized title|Steam App ID|ISBN)$/u.test(localResult.reason||''));
        const centralExact=!isLocal && record.relationship==='same-edition';
        const fields=localProvider==='humble'?global.HumbleComicLibrary.bibliographicFields(item):global.FanaticalLibrary.bibliographicFields(item);
        const other=localProvider==='humble'?global.HumbleComicLibrary.bibliographicFields(record.evidence||record):global.FanaticalLibrary.bibliographicFields(record.evidence||record);
        const policy=localProvider==='humble'?global.HumbleComicLibrary:global.FanaticalLibrary;
        const isbnFor=row=>[row?.externalIds?.isbn,row?.isbn,row?.isbns,row?.evidence?.isbn].flat().map(policy.validIsbn).filter(Boolean);
        const ids=isbnFor(item),otherIds=isbnFor(record);
        const sharedId=ids.some(id=>otherIds.includes(id))||['asin','editionId','steamAppId'].some(key=>(item[key]||item.externalIds?.[key])&&(item[key]||item.externalIds?.[key])===(record[key]||record.externalIds?.[key]||record.evidence?.[key]));
        const strength=!record.historical&&!differences.length&&(localExact||centralExact)?'strong':'weak';
        const relevance=global.BundleMatchContext.relevance({offeredTitle:item.title,title:record.title,media:item.kind||item.mediaType,relationship:record.relationship,basis:basis||localResult.possibleReason||localResult.reason,strong:strength==='strong',unit:record.evidence?.unit||record.volume||record.issue});
        if(relevance==='numbered-series'){
          view.heading='Related numbered item';view.relationship='A numbered item in this title’s series.';
          view.uncertainty=(view.uncertainty?view.uncertainty+' ':'')+'Collection membership and completeness are unconfirmed; this does not establish ownership of the collected edition.';
        }else if(relevance==='generic-numbered'){
          view.heading='Related unnumbered title';
          view.uncertainty=(view.uncertainty?view.uncertainty+' ':'')+'This record does not identify '+global.BundleMatchContext.numberedScope(item.title).label+' or its contents. It may be another edition or a collection; overlap is unconfirmed.';
        }
        candidateFacts.set(view,{libraryKey:record.itemRef?JSON.stringify([record.provider,record.itemRef]):isLocal?record:null,
          strength,relevance,
          protected:Boolean(componentTitle||record.historical||record.relationship==='same-edition'||record.relationship==='contains'||sharedId||differences.length||fields.edition||other.edition||fields.volume||fields.issue||fields.unitType||other.volume||other.issue||other.unitType),
          basis:basis||localResult.possibleReason||localResult.reason||''});
        entries.push(view);
      }
    };
    add(match.externalMatches,false,match.state==='elsewhere'||match.state==='owned-elsewhere','',true);
    add(match.independentOwnershipMatches,false,true,'',true);
    add(match.externalPossibleMatches);add(match.externalResult?.matches,false,false,'',true);add(match.externalResult?.possibleMatches);add(match.externalResult?.partialMatches);
    add(match.item,true,match.state==='owned');add(match.localMatch?.item,true,match.localMatch?.state==='owned');
    add(match.candidates,true);add(match.localMatch?.candidates,true);add(match.historicalItems,true);add(match.localMatch?.historicalItems,true);add(match.range?.items,true);add(match.localMatch?.range?.items,true);
    for(const entry of [...(match.coverage?.covered||[]),...(match.coverage?.possibleCovered||[])])add(entry.evidence);
    for(const component of match.componentMatches||[]){const title=component.offered?.title||component.item?.title||'listed component';add(component.item,true,component.state==='owned',title);add(component.externalMatches,false,false,title);add(component.externalPossibleMatches,false,false,title);add(component.externalResult?.matches,false,false,title);add(component.externalResult?.possibleMatches,false,false,title);}
    return entries;
  }

  function primaryCandidateViews(item,match) {
    const deferred=new Set((bundlePriorities.get(match)?.deferred||[]).map(entry=>entry.id));
    const views=candidateViews(item,match);
    const candidates=views.map((view,index)=>({id:String(index),...candidateFacts.get(view)})).filter(candidate=>!deferred.has(candidate.id));
    return global.BundleMatchContext.order(candidates).map(id=>views[Number(id)]);
  }
  function reconcileBundle(rows,{complete=false}={}) {
    const offers=rows.map(({item,match,target,overlapProtected,identityContext,contextIncomplete},index)=>{
      const media=item.kind||item.mediaType;
      const views=candidateViews(item,match);
      return {id:String(index),productKey:item.sourceItemId||global.LibraryMatchingPolicy.presentationTitle(item.lookupTitle||item.title,media),
        titleKey:global.LibraryMatchingPolicy.presentationTitle(item.lookupTitle||item.title,media),title:item.title,media,
        settled:['owned','elsewhere','owned-elsewhere','possible','partial','new'].includes(match.state)&&!match.lookupIncomplete&&!match.contentsLookupIncomplete&&!contextIncomplete,
        protected:Boolean(overlapProtected||target?.entries?.length||item.contents?.length||item.components?.length||match.coverage?.total||match.componentMatches?.length||/\b(?:pdf|epub|mobi|cbz|cbr|audiobook)\b/iu.test(item.format||item.title)),
        candidates:[...views.map((view,index)=>({id:String(index),...candidateFacts.get(view)})),
          ...candidateViews(item,{externalMatches:(identityContext?.matches||[]).filter(record=>record.relationship==='same-edition')}).map((view,index)=>({id:'identity-context-'+index,...candidateFacts.get(view)}))]};
    });
    const result=global.BundleMatchContext.reconcile({complete,offers});
    for(const [index,{match}]of rows.entries())bundlePriorities.set(match,result.results.get(String(index)));
    return {complete:result.complete,deferredCount:[...result.results.values()].reduce((total,value)=>total+value.deferred.length,0)};
  }
  function candidateCard(doc,view) {
    const card=doc.createElement('section');card.className='library-ui-candidate';
    const heading=doc.createElement('h3');heading.textContent=view.heading;card.append(heading);
    const title=doc.createElement('strong');title.textContent=view.title;card.append(title);
    const meta=doc.createElement('p');meta.className='library-ui-muted';meta.textContent=[view.provider,view.account,view.access].filter(Boolean).join(' \u00b7 ');card.append(meta);
    for(const text of [view.uncertainty||view.relationship,view.accessNote,view.context,...view.annotations].filter(Boolean)){const p=doc.createElement('p');p.textContent=text;card.append(p);}
    return card;
  }
  function renderDeferred(host,item,match) {
    const entries=bundlePriorities.get(match)?.deferred||[];if(!entries.length)return;
    const views=candidateViews(item,match),doc=host.ownerDocument;
    const cards=doc.createElement('div');cards.className='library-ui-candidates library-ui-deferred-candidates';
    for(const entry of entries){const view=views[Number(entry.id)];if(!view)continue;const card=candidateCard(doc,view);const note=doc.createElement('p');note.textContent='More closely matches another item in this bundle: '+entry.competingTitles.join('; ')+'.';card.append(note);cards.append(card);}
    host.append(cards);
  }

  function conclusion(item,match) {
    const view=row(item,match);
    if(view.state==='unchecked')return 'Galactic Library could not finish checking. No local match was found; retry before treating this item as new.';
    if(view.state==='partial')return (match.componentMatches?.length?'Some listed components are already in your library':'Some known contents are already in your library')+(view.fraction?' ('+view.fraction+')':'')+'. Check what remains; this does not establish ownership of the whole edition.';
    if(view.state==='possible') {
      if(candidateViews(item,match).length&&!primaryCandidateViews(item,match).length)return 'A related library item more closely matches another offer in this bundle. Review it in Match details before buying.';
      const sameTitleAccess=primaryCandidateViews(item,match).find(candidate=>candidate.heading==='Same title found' && ['Subscription access','Borrowed access','Rental access'].includes(candidate.access));
      if(match.ownershipReview && sameTitleAccess)return 'You have '+sameTitleAccess.access.toLowerCase()+' to a matching title, but permanent ownership is not confirmed.';
      if(primaryCandidateViews(item,match).some(candidate=>candidate.heading==='Related numbered item'))return 'Related numbered items were found. Review their access; membership in this collection and its complete contents are unconfirmed.';
      return match.ownershipReview?'A library item needs an ownership check. Review its access and any related editions before buying.':'A related library item was found. Check the edition or included contents before buying.';
    }
    if(view.state==='owned-elsewhere')return 'A linked library records a matching item as owned.';
    if(view.state==='owned'){
      const independent=(match.independentOwnershipMatches||[]).filter(independentGameOwnership);
      if(gamePurchase(item,match)&&independent.length)return 'Purchased from '+providerName(localProvider)+'; '+[...new Set(independent.map(record=>providerName(record.provider)))].join(', ')+' independently confirms ownership of the same game.';
      return status(item,match)==='Purchased'?'This item is in your local purchases. A purchased key does not confirm activation.':'This item is marked as owned in your local library.';
    }
    return 'No match was found in the available library data.';
  }
  function tooltip(item,match) {
    const candidates=primaryCandidateViews(item,match);
    return [status(item,match),conclusion(item,match),...candidates.slice(0,2).map(c=>c.title+' · '+c.provider+' · '+c.access),candidates.length>2?'+'+(candidates.length-2)+' more candidates':'','Open the explanation for candidates and match details.'].filter(Boolean).join('\n');
  }
  function relatedCaption(item,match) {
    const candidates=primaryCandidateViews(item,match);if(!candidates.length)return bundlePriorities.get(match)?.deferred.length?'Related candidate in Match details; closer match elsewhere in this bundle.':'';
    const first=candidates[0];
    return first.title+' · '+first.provider+' · '+first.access+(candidates.length>1?' · +'+(candidates.length-1)+' more':'');
  }
  function renderCandidates(host,item,match) {
    const doc=host.ownerDocument;
    const primary=doc.createElement('strong');primary.className='library-ui-match-status';primary.textContent=status(item,match);host.insertBefore(primary,host.querySelector('.hcl-explanation, .fanatical-library-explanation'));
    const cards=doc.createElement('div');cards.className='library-ui-candidates';
    for(const view of primaryCandidateViews(item,match))cards.append(candidateCard(doc,view));
    if(cards.children.length)host.append(cards);
    if(bundlePriorities.get(match)?.deferred.length){const note=doc.createElement('p');note.className='library-ui-muted';note.textContent='Related candidates that more closely match another bundle item are in Match details.';host.append(note);}
    if(match.lookupIncomplete||match.contentsLookupIncomplete){const note=doc.createElement('p');note.className='library-ui-warning';note.textContent='Some checks are incomplete. These results include available evidence; missing results do not prove an item is new.';host.append(note);}
    if(match.coverage?.scopeUncertain){const note=doc.createElement('p');note.textContent='The contents comparison needs series/run or language confirmation.';host.append(note);}
  }

  global.FanaticalLibrary.presentation={gamePurchase,independentGameOwnership,providerName,records,row,summary,explanation:conclusion,status,access,candidateViews,tooltip,relatedCaption,renderCandidates,primaryCandidateViews,reconcileBundle,renderDeferred};
}(globalThis));

// BEGIN SHARED NATURAL TITLE SORT
// Presentation only: never use these keys for product or issue identity.
(function(global){
  'use strict';
  const collator=new Intl.Collator('en',{numeric:true,sensitivity:'base'});
  const small=['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen'];
  const ordinal=['zeroth','first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth','eleventh','twelfth','thirteenth','fourteenth','fifteenth','sixteenth','seventeenth','eighteenth','nineteenth'];
  const tens=['twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'];
  const tensOrdinal=['twentieth','thirtieth','fortieth','fiftieth','sixtieth','seventieth','eightieth','ninetieth'];
  const atom=word=>{const a=small.indexOf(word),b=ordinal.indexOf(word),c=tens.indexOf(word),d=tensOrdinal.indexOf(word);return a>=0?a:b>=0?b:c>=0?(c+2)*10:d>=0?(d+2)*10:null;};
  function written(words){
    if(!words.length)return null;
    if(words.length===1)return atom(words[0]);
    if(words.length===2&&tens.includes(words[0])){const last=atom(words[1]);return last>0&&last<10?atom(words[0])+last:null;}
    if(words.length>=2&&small.indexOf(words[0])>0&&small.indexOf(words[0])<10&&['hundred','hundredth'].includes(words[1])){
      if(words[1]==='hundredth'&&words.length>2)return null;
      let rest=words.slice(2);if(rest[0]==='and')rest=rest.slice(1);
      const tail=rest.length?written(rest):0;return tail!==null&&tail<100?atom(words[0])*100+tail:null;
    }
    return null;
  }
  function key(title){
    return String(title??'').replace(/\b(book|volume|vol\.?|part)\s+(\d+(?:st|nd|rd|th)?\b|[a-z]+(?:[-\s]+[a-z]+){0,5})/giu,(raw,marker,phrase)=>{
      let value,used;
      if(/^\d/u.test(phrase)){value=Number.parseInt(phrase,10);used=phrase.length;}
      else{
        const tokens=[...phrase.toLowerCase().matchAll(/[a-z]+/gu)];
        for(let n=tokens.length;n>0;n--){value=written(tokens.slice(0,n).map(t=>t[0]));if(value!==null){used=tokens[n-1].index+tokens[n-1][0].length;break;}}
      }
      if(value===null||value===undefined)return raw;
      const label=/^vol/iu.test(marker)?'Volume':marker;
      return label+' '+value+phrase.slice(used);
    });
  }
  const compare=(left,right)=>collator.compare(key(left),key(right))||String(left??'').localeCompare(String(right??''));
  global.LibraryTitleSort=Object.freeze({compare,key});
})(globalThis);
// END SHARED NATURAL TITLE SORT
