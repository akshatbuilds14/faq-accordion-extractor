const $ = id => document.getElementById(id);

chrome.storage.local.get(['statusText', 'rows', 'isProcessing'], (data) => {
  if (data.statusText) $('status').textContent = data.statusText;
  if (data.rows && data.rows.length) {
    renderRows(data.rows);
    $('download').disabled = false;
  }
  if (data.isProcessing) {
    $('extract').disabled = true;
    $('clear').disabled = true;
  }
});

chrome.storage.onChanged.addListener((changes) => {
  if (changes.statusText) $('status').textContent = changes.statusText.newValue;
  if (changes.rows && changes.rows.newValue) {
    renderRows(changes.rows.newValue);
    $('download').disabled = changes.rows.newValue.length === 0;
  }
  if (changes.isProcessing) {
    const running = Boolean(changes.isProcessing.newValue);
    $('extract').disabled = running;
    $('clear').disabled = running;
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

  $('extract').disabled = true;
  $('clear').disabled = true;
  $('download').disabled = true;
  $('results').innerHTML = '';
  $('status').textContent = 'Starting background processing…';

  chrome.storage.local.set({ statusText: 'Starting queue…', rows: [], isProcessing: true });
  chrome.runtime.sendMessage({ action: 'START_EXTRACTION', urls, crawlSitemaps: $('crawlSitemaps').checked, maxPages: Number($('maxPages').value) }, () => {
    if (chrome.runtime.lastError) {
      $('status').textContent = `Could not start extraction: ${chrome.runtime.lastError.message}`;
      $('extract').disabled = false;
      $('clear').disabled = false;
      chrome.storage.local.set({ isProcessing: false });
    }
  });
});

$('clear').addEventListener('click', () => {
  if ($('clear').disabled) return;
  $('urls').value = ''; 
  $('results').innerHTML = ''; 
  $('status').textContent = 'Ready';
  $('download').disabled = true;
  chrome.storage.local.set({ statusText: 'Ready', rows: [], isProcessing: false });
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