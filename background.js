let isProcessing = false;
let cancelRequested = false;
let heartbeatTimer = null;

// While a crawl runs, refresh a heartbeat in storage. If the MV3 service
// worker is killed mid-crawl the heartbeat stops, so the popup can tell a
// live crawl from a stale `isProcessing: true` left behind in storage and
// recover instead of staying disabled forever.
const HEARTBEAT_INTERVAL_MS = 20000;

chrome.runtime.onMessage.addListener((message) => {
  if (message?.action === 'START_EXTRACTION') {
    if (!Array.isArray(message.urls) || message.urls.length === 0) return;
    if (!isProcessing) runExtractionQueue(message.urls, Boolean(message.crawlSitemaps), Number(message.maxPages) || 50);
  }
  if (message?.action === 'CANCEL_EXTRACTION' && isProcessing) {
    cancelRequested = true;
    chrome.storage.local.set({ cancelRequested: true, statusText: 'Cancelling after the current page…' });
  }
});

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (isProcessing) chrome.storage.local.set({ processingHeartbeatAt: Date.now() });
  }, HEARTBEAT_INTERVAL_MS);
}

function stopHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = null;
}

async function runExtractionQueue(inputUrls, crawlSitemaps = false, maxPages = 50) {
  isProcessing = true;
  cancelRequested = false;
  let allRows = [];
  let pagesWithFaqs = 0;
  let pagesSkipped = 0;
  let pagesFailed = 0;
  let pagesVisited = 0;
  let duplicatesSkipped = 0;
  let cancelled = false;
  // Dedupe across the whole run, not just within a page: the same FAQ block
  // repeated in a site-wide template should appear once in the CSV.
  const seenFaqKeys = new Set();
  const faqKey = f => [f.question, f.answer]
    .map(v => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase())
    .join('\n');
  let urls = [...new Set(inputUrls)];

  chrome.storage.local.set({
    cancelRequested: false,
    processingStartedAt: Date.now(),
    processingHeartbeatAt: Date.now()
  });
  startHeartbeat();

  try {
    if (crawlSitemaps) {
      try {
        updateState('Discovering pages from sitemap…', allRows, isProcessing);
        const discovered = await discoverSitemapUrls(urls[0], maxPages);
        urls = [...new Set([...urls, ...discovered])].slice(0, maxPages);
        updateState(`Sitemap discovery found ${urls.length} page(s). Starting extraction…`, allRows, isProcessing);
      } catch (error) {
        updateState(`Sitemap discovery unavailable (${error.message}). Continuing with entered URL(s)…`, allRows, isProcessing);
        await sleep(900);
        urls = urls.slice(0, maxPages);
      }
    }

    for (let i = 0; i < urls.length; i++) {
      if (cancelRequested) { cancelled = true; break; }
      pagesVisited = i + 1;
      let tab;
      try {
        updateState(`Opening page ${i + 1} of ${urls.length}…`, allRows, isProcessing);

        const u = new URL(urls[i]);
        if (!/^https?:$/.test(u.protocol)) throw new Error('Not an http(s) URL');

        // Active tab so scrolling / lazy-loaded content behaves like a real visit
        tab = await chrome.tabs.create({ url: u.href, active: false });
        await waitForTab(tab.id, 30000);
        await sleep(1200);

        if (cancelRequested) { cancelled = true; break; }

        // Chrome can finish navigation on its own internal error page (for
        // example, when a URL is blocked, unavailable, or has a certificate
        // problem). Never inject content scripts into chrome-error:// pages.
        const loadedTab = await chrome.tabs.get(tab.id);
        if (!loadedTab?.url || loadedTab.url.startsWith('chrome-error://')) {
          pagesFailed++;
          updateState(`Page ${i + 1} of ${urls.length}: Chrome could not load this page — skipped`, allRows, isProcessing);
          continue;
        }

        updateState(`Page ${i + 1} of ${urls.length}: looking for FAQ section…`, allRows, isProcessing);

        const result = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: extractFaqSection
        });

        const data = result?.[0]?.result || { faqs: [], finalUrl: u.href };

        if (!data.faqs.length) {
          pagesSkipped++;
          updateState(`Page ${i + 1} of ${urls.length}: no FAQ section — skipped`, allRows, isProcessing);
        } else {
          pagesWithFaqs++;
          let added = 0;
          data.faqs.forEach(f => {
            const key = faqKey(f);
            if (seenFaqKeys.has(key)) { duplicatesSkipped++; return; }
            seenFaqKeys.add(key);
            added++;
            allRows.push({
              no: allRows.length + 1,
              url: data.finalUrl || u.href,
              question: f.question,
              answer: f.answer,
              source: f.source
            });
          });
          const dupNote = added < data.faqs.length
            ? ` (${data.faqs.length - added} duplicate${data.faqs.length - added === 1 ? '' : 's'} skipped)`
            : '';
          updateState(`Page ${i + 1} of ${urls.length}: captured ${added} FAQs${dupNote}`, allRows, isProcessing);
        }
      } catch (e) {
        // A navigation can turn into a Chrome error page between the tab check
        // and script injection. Treat this as a per-page failure and continue.
        pagesFailed++;
        const message = String(e?.message || 'Unknown error');
        const friendlyMessage = /Frame with ID 0 is showing error page|Cannot access contents of url|The tab was closed/i.test(message)
          ? 'Chrome could not load or access this page — skipped'
          : `Page failed: ${message}`;
        updateState(`Page ${i + 1} of ${urls.length}: ${friendlyMessage}`, allRows, isProcessing);
      } finally {
        if (tab?.id) {
          try { await chrome.tabs.remove(tab.id); } catch (_) {}
        }
      }
    }
  } finally {
    isProcessing = false;
    cancelRequested = false;
    stopHeartbeat();
    const extra = [
      pagesSkipped ? `${pagesSkipped} skipped (no FAQ section)` : '',
      pagesFailed ? `${pagesFailed} failed to load` : '',
      duplicatesSkipped ? `${duplicatesSkipped} duplicate FAQ${duplicatesSkipped === 1 ? '' : 's'} skipped` : ''
    ].filter(Boolean).join(' · ');
    updateState(
      cancelled
        ? `Cancelled after ${pagesVisited} of ${urls.length} pages · ${allRows.length} FAQs captured${extra ? ' · ' + extra : ''}`
        : `Done! ${pagesWithFaqs} of ${urls.length} pages had FAQs · ${allRows.length} FAQs captured${extra ? ' · ' + extra : ''}`,
      allRows,
      isProcessing
    );
  }
}

function updateState(statusText, rows, processing) {
  chrome.storage.local.set({
    statusText,
    rows,
    isProcessing: processing,
    // A fresh heartbeat on every state change; cleared when the crawl ends so
    // a leftover `isProcessing` with no heartbeat is recognisably stale.
    processingHeartbeatAt: processing ? Date.now() : null,
    ...(processing ? {} : { cancelRequested: false })
  });
}

// Discover same-origin page URLs from robots.txt and XML sitemaps.
// No third-party crawling service or paid API is used.
async function discoverSitemapUrls(startUrl, maxPages = 50) {
  const start = new URL(startUrl);
  const origin = start.origin;
  const sitemapCandidates = new Set([`${origin}/sitemap.xml`]);
  const fetchText = async (url) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(url, { signal: controller.signal, credentials: 'omit' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.text();
    } finally { clearTimeout(timer); }
  };

  try {
    const robots = await fetchText(`${origin}/robots.txt`);
    for (const line of robots.split(/\r?\n/)) {
      const match = line.match(/^\s*Sitemap:\s*(\S+)/i);
      if (match) {
        try {
          const u = new URL(match[1]);
          if (u.protocol === 'https:' || u.protocol === 'http:') sitemapCandidates.add(u.href);
        } catch (_) {}
      }
    }
  } catch (_) { /* robots.txt is optional */ }

  const visitedSitemaps = new Set();
  const pageUrls = new Set([start.href]);
  const queue = [...sitemapCandidates];
  while (queue.length && pageUrls.size < maxPages) {
    const sitemapUrl = queue.shift();
    if (visitedSitemaps.has(sitemapUrl)) continue;
    visitedSitemaps.add(sitemapUrl);
    let xml;
    try { xml = await fetchText(sitemapUrl); } catch (_) { continue; }

    const locs = [...xml.matchAll(/<(?:[\w.-]+:)?loc\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?loc\s*>/gi)]
      .map(m => m[1].replace(/&amp;/g, '&').trim());
    const isIndex = /<\s*(?:[\w.-]+:)?sitemapindex\b/i.test(xml);
    for (const loc of locs) {
      let u;
      try { u = new URL(loc, sitemapUrl); } catch (_) { continue; }
      if (!['http:', 'https:'].includes(u.protocol)) continue;
      if (isIndex) {
        if (!visitedSitemaps.has(u.href) && queue.length < 100) queue.push(u.href);
        continue;
      }
      if (u.origin !== origin) continue;
      if (/\.(?:jpg|jpeg|png|gif|webp|svg|pdf|xml|zip|css|js|mp4|mp3|woff2?)(?:$|\?)/i.test(u.pathname)) continue;
      u.hash = '';
      if (!pageUrls.has(u.href)) pageUrls.add(u.href);
      if (pageUrls.size >= maxPages) break;
    }
  }
  return [...pageUrls].slice(0, maxPages);
}

function waitForTab(tabId, timeout) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
    };
    const finish = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      error ? reject(error) : resolve();
    };
    const onUpdated = (id, info) => {
      if (id === tabId && info.status === 'complete') finish();
    };
    const onRemoved = id => {
      if (id === tabId) finish(new Error('Page tab was closed before loading completed'));
    };
    const timer = setTimeout(() => finish(new Error('Page load timed out')), timeout);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tabId).then(tab => {
      if (tab.status === 'complete') finish();
    }).catch(() => finish(new Error('Could not access the page tab')));
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ---------------------------------------------------------------------------
// Runs inside the page (must be self-contained).
//
// 1. Scroll the whole page so lazy content renders.
// 2. Locate the FAQ section via its "FAQs" heading (never via nav links/tabs).
// 3. Scroll to it, open each question, copy question + answer, move on.
// 4. If no FAQ section exists, return nothing (page is skipped).
// ---------------------------------------------------------------------------
async function extractFaqSection() {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const sleepMs = ms => new Promise(r => setTimeout(r, ms));
  const visible = el => {
    if (!el || !el.getClientRects().length) return false;
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || node.getAttribute('aria-hidden') === 'true') return false;
    }
    return true;
  };

  // Things that are never part of an FAQ section
  const EXCLUDED = 'nav, footer, dialog, form, [role="dialog"], [role="menu"], [role="navigation"], [role="tablist"], [role="tab"], body > header';
  // Links and article cards are not FAQ toggles, even when their title ends in a question mark.
  const LABEL_EXCLUDED = EXCLUDED + ', a, button, [role="button"]';
  const CLICKABLE = 'button, [role="button"], summary, [aria-expanded], [aria-controls]';
  const REAL_TOGGLE = 'button[aria-expanded], button[aria-controls], [role="button"][aria-expanded], [role="button"][aria-controls], summary, [aria-expanded], [aria-controls]';
  const LABEL_RE = /^(faqs?|frequently asked questions\??|common questions|questions\s*(&|and)\s*answers)$/i;
  const SKIP_TEXT = /^(read more|learn more|view all|show more|book|contact|enquire|register|sign up|log ?in|get started)/i;

  const ownText = el => clean([...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' '));

  // ---- 0. Scroll through the page so lazy / animated content renders ------
  async function warmUp() {
    const step = Math.max(400, Math.floor(window.innerHeight * 0.8));
    for (let i = 0, y = 0; i < 80 && y < document.documentElement.scrollHeight; i++, y += step) {
      window.scrollTo(0, y);
      await sleepMs(150);
    }
    window.scrollTo(0, document.documentElement.scrollHeight);
    await sleepMs(500);
    window.scrollTo(0, 0);
    await sleepMs(200);
  }

  // ---- Trigger discovery ---------------------------------------------------
  // Mode A: elements whose text is a question ("...?") sitting in a clickable.
  function questionTriggers() {
    const out = [];
    const used = new Set();
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest(EXCLUDED) || el.closest('a')) continue;
      const txt = ownText(el);
      if (txt.length < 8 || txt.length > 300 || !/\?$/.test(txt)) continue;
      // Only accept actual accordion controls. A pointer cursor on a blog-card
      // heading is not sufficient evidence that the element is an FAQ toggle.
      const click = el.closest(CLICKABLE);
      if (!click || click.closest('a') || used.has(click) || !visible(click)) continue;
      used.add(click);
      out.push({ el: click, question: txt });
    }
    return out;
  }

  // Mode B (fallback): accordion-looking buttons (aria-expanded or chevron icon).
  function buttonTriggers() {
    const out = [];
    for (const b of document.querySelectorAll(REAL_TOGGLE)) {
      if (b.closest(EXCLUDED) || b.closest('a') || !visible(b)) continue;
      const txt = clean(b.textContent);
      if (txt.length < 10 || txt.length > 300 || SKIP_TEXT.test(txt)) continue;
      out.push({ el: b, question: txt });
    }
    return out;
  }

  const countIn = (node, all) => all.filter(t => node.contains(t.el)).length;

  // ---- Locate the FAQ section ---------------------------------------------
  function findRoot(all) {
    if (!all.length) return null;

    // A single FAQ is only accepted with clear section evidence (an exact
    // "FAQs"-style heading, or an explicitly named FAQ container) and only
    // inside a reasonably tight section, so lone accordion buttons elsewhere
    // on the page are still ignored.
    const SINGLE_FAQ_MAX_SECTION_ELEMENTS = 250;

    // (a) via a real "FAQs" heading / badge, then climb to the smallest
    //     ancestor that holds the trigger(s). Pick the tightest candidate.
    let best = null;
    const labels = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"],span,p,div')]
      .filter(el => !el.closest(LABEL_EXCLUDED) && LABEL_RE.test(ownText(el)));

    for (const label of labels) {
      let node = label.parentElement;
      while (node && node !== document.body && node !== document.documentElement) {
        const inside = all.filter(t => node.contains(t.el));
        const n = inside.length;
        if (n >= 2 && n <= 40) {
          const size = node.querySelectorAll('*').length;
          if (!best || size < best.size) best = { root: node, size, how: 'FAQ heading' };
          break;
        }
        if (n === 1) {
          // The heading must come before the question, and the section must
          // be tight — otherwise this is just a page-wide ancestor that
          // happens to contain both.
          const size = node.querySelectorAll('*').length;
          const headingFirst = Boolean(
            label.compareDocumentPosition(inside[0].el) & Node.DOCUMENT_POSITION_FOLLOWING
          );
          if (headingFirst && size <= SINGLE_FAQ_MAX_SECTION_ELEMENTS) {
            if (!best || size < best.size) best = { root: node, size, how: 'FAQ heading' };
            break;
          }
          if (size > SINGLE_FAQ_MAX_SECTION_ELEMENTS) break;
        }
        // If this ancestor contains an implausibly large number of triggers,
        // keep climbing only when needed rather than accepting a page-wide root.
        node = node.parentElement;
      }
    }
    if (best) return best;

    // (b) explicit faq id / class / aria-label
    // Named-container fallback is deliberately strict: generic wrappers on
    // blog listing pages sometimes contain "faq" in a theme class name.
    // Require genuine accordion toggles inside the candidate — at least two,
    // or a single one inside a tight, explicitly named container.
    const named = [...document.querySelectorAll(
      '[id~="faq" i], [id^="faq-" i], [id*="-faq-" i], [class~="faq" i], [class*="faq-accordion" i], [class*="faq_section" i], [aria-label*="frequently asked" i]'
    )]
      .filter(el => {
        if (el.closest(EXCLUDED)) return false;
        const toggles = el.querySelectorAll(REAL_TOGGLE).length;
        const n = countIn(el, all);
        if (n >= 2) return toggles >= 2;
        return n === 1 && toggles >= 1 &&
          el.querySelectorAll('*').length <= SINGLE_FAQ_MAX_SECTION_ELEMENTS;
      })
      .sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length);
    if (named.length) return { root: named[0], size: 0, how: 'FAQ container with accordion controls' };

    return null;
  }

  // ---- 1. Warm up, then find the FAQ section (retry for slow pages) -------
  await warmUp();

  let found = null;
  let all = [];
  for (let attempt = 0; attempt < 3 && !found; attempt++) {
    if (attempt) await sleepMs(1200);
    all = questionTriggers();
    found = findRoot(all);
    if (!found) {
      all = buttonTriggers();
      found = findRoot(all);
    }
  }

  // No FAQ section -> nothing captured, page is skipped
  if (!found) return { finalUrl: location.href, faqs: [] };

  const { root, how } = found;
  const triggers = all.filter(t => root.contains(t.el));

  // ---- 2. Scroll to the FAQ section ---------------------------------------
  root.scrollIntoView({ block: 'start' });
  await sleepMs(600);

  // ---- 3. Open each question, copy question + answer -----------------------
  const faqs = [];
  const seen = new Set();

  for (const t of triggers) {
    const question = t.question;
    const key = question.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    // The card = biggest ancestor (inside the section) that holds only this question
    let card = t.el;
    while (
      card.parentElement &&
      card.parentElement !== root &&
      triggers.filter(x => card.parentElement.contains(x.el)).length === 1
    ) {
      card = card.parentElement;
    }

    const readAnswer = () => {
      const ctrlId = t.el.getAttribute('aria-controls');
      const panel = ctrlId ? document.getElementById(ctrlId) : null;
      const clone = (panel || card).cloneNode(true);
      clone.querySelectorAll('button, svg, summary, [role="button"], [aria-expanded]').forEach(n => n.remove());
      let text = clean(clone.textContent);
      const i = text.toLowerCase().indexOf(key);
      if (i >= 0) text = clean(text.slice(0, i) + ' ' + text.slice(i + question.length));
      return text.toLowerCase() === key ? '' : text;
    };

    // Scroll to this question
    t.el.scrollIntoView({ block: 'center' });
    await sleepMs(350);

    // Click to open (unless it's already open)
    const alreadyOpen = t.el.getAttribute('aria-expanded') === 'true';
    if (!alreadyOpen && readAnswer().length < 3) {
      try { t.el.click(); } catch (_) {}
    }

    // Wait for the answer to appear
    let answer = '';
    for (let w = 0; w < 10; w++) {
      await sleepMs(250);
      answer = readAnswer();
      if (answer.length >= 3) break;
    }

    faqs.push({
      question,
      answer: answer.length >= 3 ? answer : '(answer not captured)',
      source: `FAQ section (${how})`
    });
  }

  return { finalUrl: location.href, faqs };
}
