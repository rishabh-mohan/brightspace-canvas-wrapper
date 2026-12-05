// File text reader (ocr.html, framed and hidden by src/filetext.js): turns a course file's bytes
// into searchable text, entirely on this computer. PDFs give their text layer through pdf.js;
// a PDF with (almost) no text layer is a scan, so its pages are drawn and read with Tesseract,
// as are images. This frame never fetches anything: the page around it downloads the file and
// posts the bytes here, and gets plain text back.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
const vendor = (file) => new URL(`../vendor/tesseract/${file}`, import.meta.url).href;

const MAX_OCR_PAGES = 15; // shortcut: scans past page 15 are not read; raise if long scanned readers matter
const SCALE = 2; // render scale for OCR: about 150 dpi for a letter page, where Tesseract does well
// Under this many characters a page, a PDF page counts as scanned (page numbers and headers alone are short).
const SCANNED_CHARS_PER_PAGE = 40;
const ALLOWED_ORIGIN = /^https:\/\/[^/]+\.brightspace\.com$|^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

let port = null;
let closing = false;
let ocrWorker = null;

function tesseract() {
  if (closing) return Promise.reject(new Error('Reader closed.'));
  if (!ocrWorker) {
    // One worker, made on first use and kept: loading the engine and English data takes a few seconds.
    const p = Promise.resolve().then(() => {
      if (closing) throw new Error('Reader closed.');
      return Tesseract.createWorker('eng', 1, {
        workerPath: vendor('worker.min.js'),
        corePath: vendor('tesseract-core-simd-lstm.wasm.js'),
        langPath: vendor(''),
        workerBlobURL: false, // extension pages may only run their own files
        cacheMethod: 'none', // the data is a local file already
      });
    }).then((w) => {
      if (closing || ocrWorker !== p) {
        if (w && typeof w.terminate === 'function') Promise.resolve(w.terminate()).catch(() => {});
        throw new Error('Reader closed.');
      }
      return w;
    }, (e) => {
      if (ocrWorker === p) ocrWorker = null;
      throw e;
    });
    ocrWorker = p;
  }
  return ocrWorker;
}

async function ocr(image) {
  if (!image || !(image.width > 0 && image.height > 0)) return '';
  if (closing) throw new Error('Reader closed.');
  const worker = await tesseract();
  if (closing) throw new Error('Reader closed.');
  return (await worker.recognize(image)).data.text;
}

const tidy = (s) => s.replace(/[ \t\f\v]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();

async function pdfText(bytes) {
  if (closing) throw new Error('Reader closed.');
  const doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: false }).promise;
  try {
    const pages = [];
    let ocrPages = 0;
    let partial = false;
    for (let n = 1; n <= doc.numPages; n++) {
      if (closing) throw new Error('Reader closed.');
      const page = await doc.getPage(n);
      try {
        const content = await page.getTextContent();
        if (closing) throw new Error('Reader closed.');
        const layer = tidy(content.items.map((i) => (i.str || '') + (i.hasEOL ? '\n' : ' ')).join(''));
        if (layer.length >= SCANNED_CHARS_PER_PAGE) {
          pages.push(layer);
        } else if (ocrPages < MAX_OCR_PAGES) {
          ocrPages++;
          const viewport = page.getViewport({ scale: SCALE });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(0, Math.ceil(viewport.width));
          canvas.height = Math.max(0, Math.ceil(viewport.height));
          let text = '';
          if (canvas.width > 0 && canvas.height > 0) {
            // 'print' draws without waiting for animation frames, which browsers pause in a hidden frame.
            await page.render({ canvasContext: canvas.getContext('2d'), viewport, intent: 'print' }).promise;
            if (closing) throw new Error('Reader closed.');
            text = tidy(await ocr(canvas));
            canvas.width = canvas.height = 0; // frees the page image now rather than at the next GC
          }
          const best = text.length > layer.length ? text : layer;
          if (best) pages.push(best);
        } else {
          partial = true;
          if (layer) pages.push(layer);
        }
      } finally {
        page.cleanup();
      }
    }
    return { text: tidy(pages.join('\n')), pages: doc.numPages, ocr: ocrPages > 0, partial };
  } finally {
    Promise.resolve(doc.destroy()).catch(() => {});
  }
}

async function imageText(bytes, type) {
  if (closing) throw new Error('Reader closed.');
  const bitmap = await createImageBitmap(new Blob([bytes], { type: type || 'image/png' }));
  const canvas = document.createElement('canvas');
  try {
    if (closing) throw new Error('Reader closed.');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    if (canvas.width === 0 || canvas.height === 0) return { text: '', pages: 1, ocr: true };
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
  try {
    return { text: tidy(await ocr(canvas)), pages: 1, ocr: true };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function close() {
  closing = true;
  if (port) {
    port.onmessage = null;
    try { port.close(); } catch {}
    port = null;
  }
  const pending = ocrWorker;
  ocrWorker = null;
  if (pending) pending.then((w) => w && typeof w.terminate === 'function' && w.terminate()).catch(() => {});
}

// One file at a time: OCR is heavy, and the page around waits for each answer anyway.
let queue = Promise.resolve();
function onPortMessage(ev) {
  const m = ev.data;
  if (!m || closing) return;
  if (m.type === 'bsx-close') {
    close();
    return;
  }
  if (m.type !== 'bsx-text' || !(m.bytes instanceof ArrayBuffer)) return;
  const reply = (body) => {
    if (!closing && port) port.postMessage({ type: 'bsx-text', id: m.id, ...body });
  };
  queue = queue.then(async () => {
    if (closing || !port) return;
    try {
      reply(m.kind === 'pdf' ? await pdfText(m.bytes) : await imageText(m.bytes, m.mime));
    } catch (e) {
      reply({ error: String((e && e.message) || e) });
    }
  });
}

addEventListener('message', (ev) => {
  if (port || closing) return;
  if (ev.source !== parent || !ALLOWED_ORIGIN.test(ev.origin) || !ev.data || ev.data.type !== 'bsx-init' || !ev.ports || !ev.ports[0]) return;
  port = ev.ports[0];
  port.onmessage = onPortMessage;
  port.postMessage({ type: 'bsx-ready' });
});
