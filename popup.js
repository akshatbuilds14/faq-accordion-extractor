const $ = id => document.getElementById(id);

// The background worker refreshes `processingHeartbeatAt` every 20s while a
// crawl runs. If it is killed mid-crawl (MV3 service workers can be), the
// heartbeat stops but `isProcessing: true` stays in storage — treat that as
// stale and recover instead of leaving Extract/Clear disabled forever. A
// missing heartbeat is also stale: it can only come from a crawl started by
// an older version, since starting a crawl now writes one immediately.
const STALE_AFTER_MS = 90000;

function setRunning(running) {
  $('extract').disabled = running;
  $('clear').disabled = running;
  $('cancel').hidden = !running;
  if (running) $('cancel').disabled = false;
}

function isStale(data) {
  return Boolean(data.isProcessing) &&
    (!data.processingHeartbeatAt || Date.now() - data.processingHeartbeatAt > STALE_AFTER_MS);
}

function recoverStaleState(rows) {
  const kept = rows && rows.length ? ` ${rows.length} FAQ(s) captured before it stopped are kept below.` : '';
  const statusText = `Previous extraction stopped unexpectedly, so the controls have been reset.${kept}`;
  $('status').textContent = statusText;
  setRunning(false);
  $('download').disabled = !(rows && rows.length);
  chrome.storage.local.set({
    statusText,
    isProcessing: false,
    cancelRequested: false,
    processingHeartbeatAt: null
  });
}

chrome.storage.local.get(['statusText', 'rows', 'isProcessing', 'processingHeartbeatAt'], (data) => {
  if (data.rows && data.rows.length) {
    renderRows(data.rows);
    $('download').disabled = false;
  }
  if (isStale(data)) {
    recoverStaleState(data.rows);
    return;
  }
  if (data.statusText) $('status').textContent = data.statusText;
  setRunning(Boolean(data.isProcessing));
});

// If the worker dies while the popup is open, no storage change fires —
// poll for a stale heartbeat so the popup recovers on its own.
setInterval(() => {
  chrome.storage.local.get(['rows', 'isProcessing', 'processingHeartbeatAt'], (data) => {
    if (isStale(data)) recoverStaleState(data.rows);
  });
}, 15000);

chrome.storage.onChanged.addListener((changes) => {
  if (changes.statusText) $('status').textContent = changes.statusText.newValue;
  if (changes.rows && changes.rows.newValue) {
    renderRows(changes.rows.newValue);
    $('download').disabled = changes.rows.newValue.length === 0;
  }
  if (changes.isProcessing) {
    setRunning(Boolean(changes.isProcessing.newValue));
  }
});

$('extract').addEventListener('click', () => {
  const rawUrls = [...new Set($('urls').value.split(/\r?\n/).map(x => x.trim()).filter(Boolean))];
  if (!rawUrls.length) { $('status').textContent = 'Paste at least one URL.'; return; }

  const urls = [];
  const invalid = [];
  for (const value of rawUrls) {
    try {
      const parsed = new URL(value);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Unsupported protocol');
      urls.push(parsed.href);
    } catch (_) {
      invalid.push(value);
    }
  }
  if (invalid.length) {
    $('status').textContent = `Fix or remove ${invalid.length} invalid URL(s). Only http:// and https:// URLs are supported.`;
    return;
  }

  setRunning(true);
  $('download').disabled = true;
  $('results').innerHTML = '';
  $('status').textContent = 'Starting background processing…';

  chrome.storage.local.set({
    statusText: 'Starting queue…',
    rows: [],
    isProcessing: true,
    cancelRequested: false,
    processingStartedAt: Date.now(),
    processingHeartbeatAt: Date.now()
  });
  chrome.runtime.sendMessage({ action: 'START_EXTRACTION', urls, crawlSitemaps: $('crawlSitemaps').checked, maxPages: Number($('maxPages').value) }, () => {
    if (chrome.runtime.lastError) {
      $('status').textContent = `Could not start extraction: ${chrome.runtime.lastError.message}`;
      setRunning(false);
      chrome.storage.local.set({ isProcessing: false, cancelRequested: false, processingHeartbeatAt: null });
    }
  });
});

$('cancel').addEventListener('click', () => {
  // If the worker already died, there is nothing to cancel — just recover.
  chrome.storage.local.get(['rows', 'isProcessing', 'processingHeartbeatAt'], (data) => {
    if (!data.isProcessing) { setRunning(false); return; }
    if (isStale(data)) { recoverStaleState(data.rows); return; }
    $('cancel').disabled = true;
    $('status').textContent = 'Cancelling after the current page…';
    chrome.runtime.sendMessage({ action: 'CANCEL_EXTRACTION' }, () => {
      if (chrome.runtime.lastError) recoverStaleState(data.rows);
    });
  });
});

$('clear').addEventListener('click', () => {
  if ($('clear').disabled) return;
  $('urls').value = '';
  $('results').innerHTML = '';
  $('status').textContent = 'Ready';
  $('download').disabled = true;
  setRunning(false);
  chrome.storage.local.set({ statusText: 'Ready', rows: [], isProcessing: false, cancelRequested: false, processingHeartbeatAt: null });
});

$('download').addEventListener('click', () => {
  chrome.storage.local.get(['rows'], (data) => {
    const rows = data.rows || [];
    const header = ['S. No.','Page URL','FAQ Question','FAQ Answer','Extraction Source'];
    // Prefix spreadsheet formula-like values to prevent CSV formula injection.
    const safeCell = value => {
      let text = String(value ?? '');
      if (/^[\\s\\u0000-\\u001f]*[=+@-]/.test(text)) text = `'${text}`;
      return `"${text.replace(/"/g, '""')}"`;
    };
    const csv = [header, ...rows.map(r => [r.no, r.url, r.question, r.answer, r.source])]
      .map(row => row.map(safeCell).join(',')).join('\r\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); 
    a.href = URL.createObjectURL(blob); 
    a.download = 'faq-accordion-extraction.csv'; 
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  });
});

function renderRows(rows) {
  $('results').innerHTML = '';
  rows.forEach(r => {
    const d = document.createElement('div'); 
    d.className = 'result'; 
    const b = document.createElement('strong'); 
    b.textContent = `${r.no}. ${r.question}`; 
    const s = document.createElement('small'); 
    s.textContent = `${r.url} (${r.source})`; 
    d.append(b, s); 
    $('results').append(d);
  });
}