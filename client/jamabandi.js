// client/jamabandi.js
// Extracts Farmer Name, Khata No, Murabba, Kilas/Khasras, and Location from Rajasthan Apna Khata Digital PDFs

const pdfParse = require('pdf-parse/lib/pdf-parse.js');

const DEVANAGARI_DIGITS = '०१२३४५६७८९';
function normalizeDigits(str) {
  return String(str || '').replace(/[०-९]/g, ch => String(DEVANAGARI_DIGITS.indexOf(ch)));
}

function cleanSpaces(str) {
  return String(str || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/[ \t]+/g, ' ').trim();
}

function cleanFieldValue(val) {
  return cleanSpaces(val)
    .replace(/^[:\-–|]+/, '')
    .replace(/\s*\(कोड[^)]*\)/gi, '')
    .replace(/\s+(?:तहसील|जिला|ग्राम|गाँव|मौजा|सम्वत|खाता|पटवार|भू[\-\s]*अभिलेख|निरीक्षक|गिरदावर).*$/i, '')
    .trim();
}

function cleanFarmerName(rawLine) {
  let s = cleanSpaces(normalizeDigits(rawLine));
  // Remove leading label like "काश्तकार का नाम:" then leading serial numbers like "1.", "1)"
  s = s.replace(/^(?:काश्तकार|खातेदार)(?:\s*का\s*नाम)?\s*[:\-–]+\s*/i, '').trim();
  s = s.replace(/^\d+\s*[.)\-:]\s*/, '').trim();
  // Remove father/husband/caste/address/share suffix (Unicode-safe whitespace boundaries instead of ASCII \b)
  s = s.replace(/\s+(?:पुत्र|पुत्री|पत्नी|बेवा|विधवा|उर्फ|पिता|पति|जाति|कौम|निवासी|नि\.|हिस्सा|खातेदार|संरक्षक|सरपरस्त|नाबालिग|बालिग|s\/o|w\/o|d\/o|c\/o)(?:\s|$|:|\/|\.)[\s\S]*$/i, '');
  // Remove slash guardian pattern if present like "रमेश / मोहन"
  s = s.replace(/\s*\/\s*[\s\S]*$/, '');
  // Remove stray punctuation and numbers
  s = s.replace(/[0-9:;,|()\[\]]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length < 2 || s.length > 60) return '';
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
    /(?:भू[\-\s]*अभिलेख\s*निरीक्षक\s*वृत्त|निरीक्षक\s*वृत्त|गिरदावर\s*वृत्त|Girdawar(?:\s*Circle)?)\s*[:\-–]{1,2}\s*([^\n,|]+)/i,
  ]);
  const patwar = extractMatch(normalized, [
    /(?:पटवार\s*(?:हल्का|मण्डल)|Patwar(?:\s*Halka)?)\s*[:\-–]{1,2}\s*([^\n,|]+)/i,
  ]);
  const village = extractMatch(normalized, [
    /(?:ग्राम\s*(?:का\s*नाम)?|गाँव|मौजा|Village)\s*[:\-–]{1,2}\s*([^\n,|]+)/i,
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
    if (/(?:पुत्र|पत्नी|पुत्री|बेवा|विधवा|s\/o|w\/o|d\/o|हिस्सा|निवासी)/i.test(line) && !/^(?:जिला|तहसील|ग्राम|पटवार|खाता\s*संख्या)/i.test(line)) {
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
    const muraLabelMatch = normalized.match(/मुरब्बा\s*(?:नं\.?|न\.?|संख्या)?\s*[:\-–]?\s*(\d{1,5}(?:\/\d{1,3})?)/i);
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
      let scanText = normalized;
      const startMatch = normalized.search(/(?:खसरा\s*(?:सं\.?|संख्या)|किला\s*(?:सं\.?|संख्या)|Khasra\s*No)/i);
      if (startMatch !== -1) {
        scanText = normalized.slice(startMatch);
      }
      const endMatch = scanText.search(/(?:कुल\s*खसरे|कुल\s*रकबा|टिप्पणी|कैफियत|नोट\s*:)/i);
      if (endMatch !== -1) {
        scanText = scanText.slice(0, endMatch);
      }

      const khasraSet = new Set();
      const scanLines = scanText.split('\n');
      for (const ln of scanLines) {
        const cleanLn = cleanSpaces(ln);
        if (!cleanLn) continue;
        if (/^(?:जिला|तहसील|ग्राम|पटवार|खाता\s*संख्या|काश्तकार)/i.test(cleanLn)) continue;

        const hasDecimalArea = /\b\d+\.\d{2,4}\b/.test(cleanLn);
        if (!hasDecimalArea && startMatch === -1) continue;

        const withoutDatesAndAreas = cleanLn
          .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, ' ')
          .replace(/\b\d+\.\d+\b/g, ' ')
          .replace(/(?:हिस्सा|सम्वत|Samvat)\s*[0-9\-\/]+/gi, ' ');

        const tokens = withoutDatesAndAreas.match(/(?<![.\d])\b(\d{1,5}(?:\/\d{1,4})?)\b(?![.\d])/g) || [];
        for (const tok of tokens) {
          if (/^20[0-9]{2}$/.test(tok) || /^19[0-9]{2}$/.test(tok)) continue;
          if (khataNo && tok === khataNo && !cleanLn.includes(tok + ' ')) continue;
          khasraSet.add(tok);
          break;
        }
      }

      if (khasraSet.size > 0) {
        if (mode === 'canal' && murabba) {
          // Format 1-25 kilas if table rows under Murabba lacked 18-digit codes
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

  if (!farmerName && !khataNo && !kilas && !murabba) {
    const err = new Error('Is PDF se Jamabandi ka data (Naam, Khata ya Khasra) extract nahi ho paya. Kripya Apna Khata ki original PDF upload karein.');
    err.code = 'NO_DATA_FOUND';
    throw err;
  }

  return {
    mode,
    farmerName,
    farmerCandidates: farmerCandidates.slice(0, 8),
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

async function parseJamabandiPdfBuffer(buffer) {
  const data = await pdfParse(buffer);
  return parseApnaKhataText(data && data.text ? data.text : '');
}

module.exports = {
  parseApnaKhataText,
  parseJamabandiPdfBuffer,
};
