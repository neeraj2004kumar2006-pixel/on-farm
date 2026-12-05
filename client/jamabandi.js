// client/jamabandi.js
// Extracts Farmer Name, Khata No, Murabba, Kilas/Khasras, and Location from Rajasthan Apna Khata PDFs
// Includes automatic Chrome/Edge visual render + Tesseract (eng+hin) OCR fallback for CMap-garbled and image PDFs.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const pdfParse = require('pdf-parse/lib/pdf-parse.js');
const { chromium } = require('playwright');
const Tesseract = require('tesseract.js');

const DEVANAGARI_DIGITS = '०१२३४५६७८९';
function normalizeDigits(str) {
  return String(str || '').replace(/[०-९]/g, ch => String(DEVANAGARI_DIGITS.indexOf(ch)));
}

function cleanSpaces(str) {
  return String(str || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/[ \t]+/g, ' ').trim();
}

function findChromeExecutable(overridePath) {
  const candidates = [
    overridePath,
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function cleanFieldValue(val) {
  return cleanSpaces(val)
    .replace(/^[:\-–|]+/, '')
    .replace(/\s*\(कोड[^)]*\)/gi, '')
    .replace(/(?:खाता\s*संख्या|(?:भूमि|भूिम)\s*धारक|(?:अंतिम|अंितम)\s*चौसला|आधार\s*संवत|भू[\.\-\s]*अभि(?:लेख|\.)?\s*नि(?:रीक्षक)?).*$/i, '')
    .replace(/\s+(?:तहसील|जिला|ग्राम|गाँव|मौजा|सम्वत|खाता|पटवार|भू[\.\-\s]*अभि(?:लेख|\.)?|भूमि\s*धारक|निरीक्षक|गिरदावर|अंतिम\s*चौसला|आधार\s*संवत|क्षेत्रफल|जमाब[नद]ी).*$/i, '')
    .replace(/[:\-–|,;]+$/g, '')
    .trim();
}

function cleanFarmerName(rawLine) {
  let s = cleanSpaces(normalizeDigits(rawLine));
  // Remove leading label like "काश्तकार का नाम:" then leading serial numbers like "1.", "1)"
  s = s.replace(/^(?:काश्तकार|खातेदार)(?:\s*का\s*नाम)?\s*[:\-–]+\s*/i, '').trim();
  s = s.replace(/^\d+\s*[.)\-:]\s*/, '').trim();
  // Remove father/husband/caste/address/share suffix (includes OCR variants like पत्रि/पत्नि/Uf and trailing hyphens)
  s = s.replace(/\s+(?:पुत्र|पुत्रि|पुत्री|पत्नी|पत्नि|पत्रि|बेवा|विधवा|उर्फ|पिता|पति|जाति|कौम|निवासी|नि\.|हिस्सा|खातेदार|संरक्षक|सरपरस्त|नाबालिग|बालिग|अ\.विव\.|uf|s\/o|w\/o|d\/o|c\/o)(?:\s|$|:|\/|\.|[-–])[\s\S]*$/i, '');
  // Remove slash guardian pattern if present like "रमेश / मोहन"
  s = s.replace(/\s*\/\s*[\s\S]*$/, '');
  // Remove stray punctuation and numbers
  s = s.replace(/[0-9:;,|()\[\]]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length < 2 || s.length > 60) return '';
  if (/^(?:यदि|नोट|कुल|प्रपत्र|पृष्ठ|आवेदक|अन्य|सभी|कोई|नहीं|खाता|खसरा|जमाब[नद]ी|विवरण|दिनांक|संख्या|सरकार)$/i.test(s)) return '';
  return s;
}

function formatKilasCompact(nums) {
  const sorted = Array.from(new Set(nums.map(n => Number(n)).filter(n => n > 0))).sort((a, b) => a - b);
  if (!sorted.length) return '';
  const parts = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i <= sorted.length; i++) {
    const cur = sorted[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      parts.push(start === prev ? String(start) : `${start}-${prev}`);
      start = cur;
      prev = cur;
    }
  }
  return parts.join(', ');
}

function decode18DigitCanalCode(code) {
  if (!/^\d{18}$/.test(code)) return null;
  const mMain = parseInt(code.slice(0, 11), 10);
  const sep = code[11];
  const mSub = parseInt(code.slice(12, 14), 10);
  const kMain = parseInt(code.slice(14, 16), 10);
  const kSub = parseInt(code.slice(16, 18), 10);
  if (sep !== '0' || mMain <= 0 || kMain < 1 || kMain > 25) return null;
  const murabba = mSub > 0 ? `${mMain}/${mSub}` : `${mMain}`;
  return { code, murabba, mMain, mSub, kMain, kSub };
}

function extractMatch(text, regexes) {
  for (const rx of regexes) {
    const m = text.match(rx);
    if (m && m[1]) {
      const cleaned = cleanFieldValue(m[1]);
      if (cleaned) return cleaned;
    }
  }
  return '';
}

function parseApnaKhataText(rawText) {
  const normalized = normalizeDigits(rawText || '').replace(/\r\n/g, '\n');
  const trimmed = cleanSpaces(normalized);

  if (trimmed.length < 40) {
    const err = new Error('Is PDF me readable digital text nahi mila (yeh scanned photo/image PDF lag rahi hai). Kripya Apna Khata portal se download ki gayi original digital Jamabandi PDF upload karein.');
    err.code = 'SCANNED_OR_EMPTY_PDF';
    throw err;
  }

  const looksLikeJamabandi = /(खाता|खसरा|जमाब[नद]|काश्तकार|खातेदार|मुरब्बा|Apna\s*Khata|Jamabandi|Khata|Khasra|\b\d{18}\b)/i.test(normalized);
  if (!looksLikeJamabandi) {
    const err = new Error('Yeh file Rajasthan Apna Khata Jamabandi PDF nahi lag rahi hai. Kripya sahi original Jamabandi PDF upload karein.');
    err.code = 'UNRECOGNIZED_PDF';
    throw err;
  }

  // 1. Location metadata
  const district = extractMatch(normalized, [
    /(?:जिला|District)\s*[:\-–]{1,2}\s*([^\n,|]+)/i,
  ]);
  const tehsil = extractMatch(normalized, [
    /(?:तहसील|Tehsil)\s*[:\-–]{1,2}\s*([^\n,|]+)/i,
  ]);
  const girdawar = extractMatch(normalized, [
    /(?:भू[\.\-\s]*अभि(?:लेख)?[\.,\s]*नि(?:रीक्षक)?[\.\-\s]*(?:वृत्त|क्षेत्र)|निरीक्षक\s*(?:वृत्त|क्षेत्र)|गिरदावर\s*(?:वृत्त|क्षेत्र)|Girdawar(?:\s*Circle)?)\s*[:\-–]{1,2}\s*([^\n,|]+)/i,
  ]);
  const patwar = extractMatch(normalized, [
    /(?:पटवार\s*(?:हल्का|मण्डल)|Patwar(?:\s*Halka)?)\s*[:\-–]{1,2}\s*([^\n,|]+)/i,
  ]);
  const village = extractMatch(normalized, [
    /(?:ग्राम\s*(?:का\s*नाम)?|गाँव|मौजा|Village|^\S{1,3}म\s*का\s*नाम)\s*[:\-–]{1,2}\s*([^\n,|]+)/im,
  ]);

  // 2. Khata Number (prefer New Khata)
  const khataNo = extractMatch(normalized, [
    /(?:खाता\s*संख्या\s*\(?\s*नया\s*\)?|नया\s*खाता\s*(?:सं\.?|संख्या))\s*[:\-–]{1,2}\s*([0-9]+(?:\/[0-9]+)?)/i,
    /(?:खाता\s*(?:सं\.?|संख्या)|Khata\s*No\.?)\s*[:\-–]{1,2}\s*([0-9]+(?:\/[0-9]+)?)/i,
  ]);

  // 3. Farmer / Kaashtkaar Names
  const farmerCandidates = [];
  const seenFarmers = new Set();
  const addCandidate = (candidate) => {
    const clean = cleanFarmerName(candidate);
    if (clean && !seenFarmers.has(clean)) {
      seenFarmers.add(clean);
      farmerCandidates.push(clean);
    }
  };

  const lines = normalized.split('\n').map(l => cleanSpaces(l)).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^(?:जिला|तहसील|ग्राम|गाँव|मौजा|पटवार|खाता\s*संख्या|भूमि\s*धारक|आवेदक|ई-हस्ताक्षर|प्रपत्र|पृष्ठ)/i.test(line)) {
      continue;
    }
    if (/(?:पुत्र|पुत्रि|पुत्री|पत्नी|पत्नि|पत्रि|बेवा|विधवा|s\/o|w\/o|d\/o|हिस्सा|निवासी|खातेदार|जाति)/i.test(line)) {
      addCandidate(line);
    } else if (/^(?:काश्तकार|खातेदार)(?:\s*का\s*नाम)?\s*[:\-–]/i.test(line)) {
      const after = line.replace(/^(?:काश्तकार|खातेदार)(?:\s*का\s*नाम)?\s*[:\-–]\s*/i, '');
      if (after) addCandidate(after);
      else if (lines[i + 1]) addCandidate(lines[i + 1]);
    }
  }
  const farmerName = farmerCandidates[0] || '';

  // 4. Extract Canal (18-digit / Murabba+Kila) OR Non-Canal Normal Khasra Numbers
  let mode = 'non_canal';
  let murabba = '';
  let kilas = '';
  let subKilas = '';
  let murabbaGroups = [];

  const raw18Matches = normalized.match(/\b\d{18}\b/g) || [];
  const decoded18 = raw18Matches.map(decode18DigitCanalCode).filter(Boolean);

  if (decoded18.length > 0) {
    mode = 'canal';
    const groupMap = new Map();
    for (const item of decoded18) {
      if (!groupMap.has(item.murabba)) groupMap.set(item.murabba, []);
      groupMap.get(item.murabba).push(item);
    }

    murabbaGroups = Array.from(groupMap.entries()).map(([mKey, items]) => {
      const mainNums = items.map(x => x.kMain);
      const subItems = items.filter(x => x.kSub > 0).map(x => `${x.kMain}/${x.kSub}`);
      return {
        murabba: mKey,
        kilas: formatKilasCompact(mainNums),
        subKilas: Array.from(new Set(subItems)).join(', '),
        count: items.length,
      };
    });

    murabba = murabbaGroups[0].murabba;
    kilas = murabbaGroups[0].kilas;
    subKilas = murabbaGroups[0].subKilas;
  } else {
    const muraLabelMatch = normalized.match(/मुरब्बा\s*(?:नं\.?|न\.?|संख्या)?\s*[,.;:\-–]?\s*(\d{1,5}(?:\/\d{1,3})?)/i);
    const kilaLabelMatch = normalized.match(/किला\s*(?:नं\.?|न\.?|संख्या)?\s*[:\-–]?\s*([0-9,\s\-\/]+?)(?=\n|कुल|रकबा|हेक्टेयर|$)/i);

    if (muraLabelMatch && muraLabelMatch[1]) {
      mode = 'canal';
      murabba = muraLabelMatch[1].trim();
      if (kilaLabelMatch && kilaLabelMatch[1]) {
        const tokens = kilaLabelMatch[1].split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
        const mainNums = [];
        const subs = [];
        for (const t of tokens) {
          const m = t.match(/^(\d+)(?:\/(\d+))?$/);
          if (m) {
            const km = parseInt(m[1], 10);
            const ks = parseInt(m[2] || 0, 10);
            if (km >= 1 && km <= 25) {
              mainNums.push(km);
              if (ks > 0) subs.push(`${km}/${ks}`);
            }
          }
        }
        kilas = formatKilasCompact(mainNums);
        subKilas = Array.from(new Set(subs)).join(', ');
      }
    }

    if (!kilas) {
      const headerMatch = normalized.match(/(?:खसरा\s*(?:सं\.?|संख्या)|खसरा\s+क्षेत्रफल|किला\s*(?:सं\.?|संख्या)|Khasra\s*No)[^\n]*(?:\n\s*संख्या[^\n]*)?/i);
      const hasTableHeader = Boolean(headerMatch);
      let scanText = hasTableHeader
        ? normalized.slice(headerMatch.index + headerMatch[0].length)
        : normalized;

      const endMatch = scanText.search(/(?:कुल\s*(?:खसरे|खसरा|किता|रकबा)|आवेदक\s*की\s*सूचना|ई-हस्ताक्षर|भूमि\s*प्रकार\s*के\s*अनुसार|नोट\s*[:\-–]|कैफियत\s*[:\-–])/i);
      if (endMatch !== -1) {
        scanText = scanText.slice(0, endMatch);
      }

      const khasraSet = new Set();
      const tableMurabbaMap = new Map();
      let currentMurabba = murabba || '';
      let sawKilaPrefix = false;

      const scanLines = scanText.split('\n');
      for (const ln of scanLines) {
        const cleanLn = cleanSpaces(ln);
        if (!cleanLn) continue;
        if (/^(?:जिला|तहसील|ग्राम|गाँव|मौजा|पटवार|खाता\s*संख्या|काश्तकार|प्रपत्र|पृष्ठ)/i.test(cleanLn)) continue;

        // Detect Murabba header lines like "मु.न. 108/64", "मुन, 228/47", or OCR variants "HA. 108/64", "M.N. 228/47"
        const looksLikeKilaRow = /(?:^|\s)कि\.?\s*न\.?/i.test(cleanLn)
          || /\b\d+\.\d{2,4}\b/.test(cleanLn)
          || /(?:खाला|कमाण्ड|अनकमाण्ड|नहर|नहरी|बारानी|चाही|सिंचित|असिंचित|प\.?न\.?|3FHHUS|3FHHIUS)/i.test(cleanLn);
        let muraInlineMatch =
          cleanLn.match(/^(?:मु\.?\s*न[ं\.]?|मुन|मुरब्बा(?:\s*(?:नं\.?|न\.?|संख्या))?)[.,;:\-–\s]*(\d{1,5}(?:\/\d{1,3})?)\b/i)
          || cleanLn.match(/^(?:HA|H\.?A|M\.?N|M\.?No)[.,;:\-–\s]*(\d{1,5}\/\d{1,3})\b/i);
        if (!muraInlineMatch && !looksLikeKilaRow) {
          const ocrMura = cleanLn.match(/^\S{1,6}[.,;:\-–]+\s*(\d{2,5}\/\d{1,3})\b/);
          if (ocrMura && parseInt(ocrMura[1].split('/')[0], 10) > 25) {
            muraInlineMatch = ocrMura;
          }
        }
        if (muraInlineMatch && muraInlineMatch[1]) {
          currentMurabba = muraInlineMatch[1].trim();
          if (!tableMurabbaMap.has(currentMurabba)) {
            tableMurabbaMap.set(currentMurabba, []);
          }
          if (!looksLikeKilaRow) continue;
        }

        const hasKilaPrefix = /(?:^|\s)कि\.?\s*न\.?/i.test(cleanLn);
        const hasDecimalArea = /\b\d+\.\d{2,4}\b/.test(cleanLn);
        // OCR sometimes drops the dot on 4-decimal areas (e.g. 0.2529 -> 02529)
        const hasOcrAreaAndClass = /\b0\d{4}\b/.test(cleanLn) && /(?:अनकमाण्ड|कमाण्ड|नहर|नहरी|बारानी|चाही|सिंचित|असिंचित|3FHHUS|3FHHIUS)/i.test(cleanLn);
        if (!hasKilaPrefix && !hasDecimalArea && !hasOcrAreaAndClass) continue;

        if (hasKilaPrefix) sawKilaPrefix = true;

        const withoutDatesAndAreas = cleanLn
          .replace(/(?:^|\s)कि\.?\s*न\.?\s*/gi, ' ')
          .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, ' ')
          .replace(/\b\d+\.\d+\b/g, ' ')
          .replace(/\b0\d{4}\b/g, ' ')
          .replace(/(?:हिस्सा|सम्वत|Samvat)\s*[0-9\-\/]+/gi, ' ');

        const tokens = withoutDatesAndAreas.match(/(?<![.\d])\b(\d{1,5}(?:\/\d{1,4})?)\b(?![.\d])/g) || [];
        for (const tok of tokens) {
          if (/^20[0-9]{2}$/.test(tok) || /^19[0-9]{2}$/.test(tok)) continue;
          if (khataNo && tok === khataNo && !cleanLn.includes(tok + ' ')) continue;
          khasraSet.add(tok);
          if (currentMurabba) {
            if (!tableMurabbaMap.has(currentMurabba)) tableMurabbaMap.set(currentMurabba, []);
            tableMurabbaMap.get(currentMurabba).push(tok);
          }
          break;
        }
      }

      if (tableMurabbaMap.size > 0) {
        const builtGroups = [];
        for (const [mKey, rawTokens] of tableMurabbaMap.entries()) {
          const kMains = [];
          const kSubs = [];
          for (const tok of rawTokens) {
            const m = tok.match(/^(\d+)(?:\/(\d+))?$/);
            if (m && parseInt(m[1], 10) >= 1 && parseInt(m[1], 10) <= 25) {
              kMains.push(parseInt(m[1], 10));
              if (m[2]) kSubs.push(tok);
            }
          }
          if (kMains.length > 0) {
            builtGroups.push({
              murabba: mKey,
              kilas: formatKilasCompact(kMains),
              subKilas: Array.from(new Set(kSubs)).join(', '),
              count: new Set(kMains).size,
            });
          }
        }
        if (builtGroups.length > 0) {
          mode = 'canal';
          murabbaGroups = builtGroups;
          murabba = builtGroups[0].murabba;
          kilas = builtGroups[0].kilas;
          subKilas = builtGroups[0].subKilas;
        }
      }

      if (!kilas && khasraSet.size > 0) {
        if ((mode === 'canal' || sawKilaPrefix) && currentMurabba) {
          const kMains = [];
          const kSubs = [];
          let allValidKila = true;
          for (const tok of khasraSet) {
            const m = tok.match(/^(\d+)(?:\/(\d+))?$/);
            if (m && parseInt(m[1], 10) >= 1 && parseInt(m[1], 10) <= 25) {
              kMains.push(parseInt(m[1], 10));
              if (m[2]) kSubs.push(tok);
            } else {
              allValidKila = false;
            }
          }
          if (allValidKila && kMains.length > 0) {
            mode = 'canal';
            murabba = currentMurabba;
            kilas = formatKilasCompact(kMains);
            subKilas = Array.from(new Set(kSubs)).join(', ');
          } else {
            mode = 'non_canal';
            murabba = '';
            kilas = Array.from(khasraSet).join(', ');
          }
        } else {
          mode = 'non_canal';
          kilas = Array.from(khasraSet).join(', ');
        }
      }
    }
  }

  if ((!farmerName && !khataNo && !kilas && !murabba) || (!khataNo && !kilas && !murabba && !district && !tehsil && !village)) {
    const err = new Error('Is PDF se Jamabandi ka data (Naam, Khata ya Khasra) extract nahi ho paya. Kripya Apna Khata ki original PDF upload karein.');
    err.code = 'NO_DATA_FOUND';
    throw err;
  }

  return {
    mode,
    farmerName,
    farmerCandidates: farmerCandidates.slice(0, 30),
    khataNo,
    murabba,
    kilas,
    subKilas,
    murabbaGroups,
    location: {
      district,
      tehsil,
      girdawar,
      patwar,
      village,
    },
  };
}

async function ocrPdfWithBrowser(buffer, numPages = 1, options = {}) {
  const executablePath = findChromeExecutable(options.executablePath);
  if (!executablePath) {
    const err = new Error('PDF OCR ke liye Chrome ya Microsoft Edge browser nahi mila. Kripya Google Chrome install karein.');
    err.code = 'OCR_BROWSER_MISSING';
    throw err;
  }

  const tempPdfPath = path.join(os.tmpdir(), `onfarm-jamabandi-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  const tessCacheDir = path.join(process.env.ONFARM_USER_DATA || os.tmpdir(), 'onfarm-tessdata');
  fs.mkdirSync(tessCacheDir, { recursive: true });
  fs.writeFileSync(tempPdfPath, buffer);

  let browser;
  let worker;
  try {
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--disable-dev-shm-usage'],
    });
    const context = await browser.newContext({
      viewport: { width: 1200, height: 1700 },
      deviceScaleFactor: 3,
    });

    worker = await Tesseract.createWorker('eng+hin', 1, {
      cachePath: tessCacheDir,
      logger: () => {},
    });

    const pagesToRead = Math.min(Math.max(Number(numPages) || 1, 1), 5);
    const fileUrl = pathToFileURL(tempPdfPath).href;
    const chunks = [];

    for (let p = 1; p <= pagesToRead; p++) {
      const page = await context.newPage();
      try {
        await page.goto(`${fileUrl}#page=${p}&toolbar=0&navpanes=0&scrollbar=0&view=FitH`, {
          waitUntil: 'load',
          timeout: 20000,
        });
        await page.waitForTimeout(1500);
        const pngBuffer = await page.screenshot({ type: 'png' });
        const { data: { text } } = await worker.recognize(pngBuffer);
        if (text) chunks.push(text);
      } finally {
        await page.close().catch(() => {});
      }
    }

    await context.close().catch(() => {});
    return chunks.join('\n');
  } finally {
    if (worker) await worker.terminate().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    if (fs.existsSync(tempPdfPath)) {
      try { fs.unlinkSync(tempPdfPath); } catch {}
    }
  }
}

function extractionScore(res) {
  if (!res) return 0;
  let score = 0;
  if (res.kilas) score += 4;
  if (res.khataNo) score += 3;
  if (res.farmerName) score += 2;
  if (res.location && (res.location.district || res.location.tehsil || res.location.village)) score += 1;
  return score;
}

async function parseJamabandiPdfBuffer(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.subarray(0, 1024).toString('latin1').includes('%PDF-')) {
    const err = new Error('Yeh valid PDF file nahi hai. Kripya Apna Khata ki original PDF upload karein.');
    err.code = 'INVALID_PDF';
    throw err;
  }

  let rawText = '';
  let numPages = 0;
  try {
    const data = await pdfParse(buffer);
    rawText = data && data.text ? data.text : '';
    numPages = (data && data.numpages) || 1;
  } catch {
    // Newer Chrome/scanner PDFs may use compressed XRef streams unsupported by pdf-parse@1.1.1;
    // let Chrome headless render + OCR handle them cleanly.
    const pageMatches = buffer.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g);
    numPages = Math.max(1, pageMatches ? pageMatches.length : 1);
  }

  let textResult = null;
  let textErr = null;
  try {
    textResult = parseApnaKhataText(rawText);
    if (textResult.farmerName && textResult.khataNo && textResult.kilas) {
      return textResult;
    }
  } catch (err) {
    textErr = err;
  }

  // Fallback to Chrome/Edge 3x visual render + Tesseract eng+hin OCR when:
  // 1) Pure text extraction failed/threw (scanned PDF, modern XRef PDF, or broken ToUnicode CMap like Nirmala UI)
  // 2) Core fields (farmerName / khataNo / kilas) were incomplete from raw PDF text
  const ocrText = await ocrPdfWithBrowser(buffer, numPages, options);
  try {
    const ocrResult = parseApnaKhataText(ocrText);
    if (!textResult || extractionScore(ocrResult) >= extractionScore(textResult)) {
      return ocrResult;
    }
    return textResult;
  } catch (ocrErr) {
    if (textResult) return textResult;
    throw ocrErr || textErr;
  }
}

module.exports = {
  parseApnaKhataText,
  parseJamabandiPdfBuffer,
};
