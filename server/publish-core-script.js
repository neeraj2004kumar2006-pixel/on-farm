// server/publish-core-script.js
// Reads formActions logic, fixes selectors, encrypts it, and publishes to Supabase cloud!

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { createClient } = require('@supabase/supabase-js');
const { encryptScript } = require('./security');

const supabase = createClient(process.env.SUPABASE_URL || 'http://localhost:54321', process.env.SUPABASE_SERVICE_ROLE_KEY || 'dummy_key');

// The Core Form Automation Logic that will be encrypted and sent to RAM
const coreAutomationCode = `
// On-Farm Core Cloud Automation Logic (Version 1.0.0)

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function parseDate(raw) {
  if (raw instanceof Date) return raw;
  const s = String(raw).trim();
  const m = s.match(/^(\\d{1,2})[\\/\\-](\\d{1,2})[\\/\\-](\\d{4})$/);
  if (!m) return new Date();
  const [, dd, mm, yyyy] = m;
  return new Date(Number(yyyy), Number(mm) - 1, Number(dd));
}

function normLoc(s) {
  return String(s || '').trim().replace(/\\s+/g, ' ').toLowerCase();
}

async function ensureLocationSelected(page, row, log) {
  const steps = [
    { key: 'District', selectName: 'INSURANCE District', label: 'District' },
    { key: 'Tehsil', selectName: 'INSURANCE Tehsil', label: 'Tehsil' },
    { key: 'GirdawarCircle', selectName: 'INSURANCE GirdawarCircle', label: 'Girdawar Circle' },
    { key: 'PatwarHalka', selectName: 'INSURANCE PatwarHalka', label: 'Patwar Halka' },
    { key: 'Village', selectName: 'INSURANCE Village', label: 'Village' },
  ];

  // 0ms fast-path if no location overrides provided on this row
  const hasAny = steps.some(s => row[s.key] && String(row[s.key]).trim());
  if (!hasAny) return;

  let changedAny = false;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const wanted = row[step.key] ? String(row[step.key]).trim() : '';
    if (!wanted) continue;

    const sel = page.locator('select[name="' + step.selectName + '"]').first();
    if (!(await sel.count())) continue;

    const currentText = await sel.evaluate(el => {
      const opt = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
      return opt ? opt.text.trim() : '';
    }).catch(() => '');

    // Skip immediately when portal dropdown already matches this row's location
    if (normLoc(currentText) === normLoc(wanted)) {
      continue;
    }

    let matchedLabel = null;
    for (let attempt = 0; attempt < 25; attempt++) {
      const opts = await sel.locator('option').allTextContents().catch(() => []);
      const cleanOpts = opts.map(t => t.trim()).filter(Boolean);
      matchedLabel = cleanOpts.find(o => normLoc(o) === normLoc(wanted));
      if (!matchedLabel) {
        const wantedN = normLoc(wanted);
        const partial = cleanOpts.filter(o => {
          const oN = normLoc(o);
          return oN !== 'select' && (oN.includes(wantedN) || wantedN.includes(oN));
        });
        if (partial.length === 1) matchedLabel = partial[0];
      }
      if (matchedLabel) break;
      await page.waitForTimeout(300);
    }

    if (!matchedLabel) {
      throw new Error(step.label + ' option "' + wanted + '" portal dropdown me nahi mila.');
    }

    await sel.selectOption({ label: matchedLabel });
    changedAny = true;
    if (log) log('Location updated -> ' + step.label + ': ' + matchedLabel);

    // Wait briefly for child cascading dropdown to populate if a lower level exists
    const nextStep = steps[i + 1];
    if (nextStep) {
      await page.waitForTimeout(350);
      const nextSel = page.locator('select[name="' + nextStep.selectName + '"]').first();
      if (await nextSel.count()) {
        for (let w = 0; w < 20; w++) {
          const cnt = await nextSel.locator('option').count().catch(() => 0);
          if (cnt > 1) break;
          await page.waitForTimeout(250);
        }
      }
    }
  }

  if (changedAny) {
    // Allow PMFBY Crop dropdown to refresh after location switch
    await page.waitForTimeout(500);
  }
}

async function selectCrop(page, cropValue, log) {
  const wanted = cropValue.trim();
  for (let attempt = 0; attempt < 15; attempt++) {
    const selects = page.locator('select');
    const count = await selects.count();
    for (let i = 0; i < count; i++) {
      const sel = selects.nth(i);
      let opts = [];
      try { opts = (await sel.locator('option').allTextContents()).map(t => t.trim()); } catch {}
      if (opts.includes(wanted)) {
        await sel.selectOption({ label: wanted });
        if (log) log('Crop selected: ' + wanted);
        return sel;
      }
    }
    await page.waitForTimeout(300);
  }
  throw new Error('Crop dropdown option nahi mila: ' + wanted);
}

async function selectOwnership(page, ownershipValue, cropSelect, log) {
  const wanted = ownershipValue.trim();
  const wantedLower = wanted.toLowerCase();
  const selects = page.locator('select');
  const count = await selects.count();
  for (let i = 0; i < count; i++) {
    const sel = selects.nth(i);
    let opts = [];
    try { opts = (await sel.locator('option').allTextContents()).map(t => t.trim().toLowerCase()); } catch {}
    if (opts.includes(wantedLower)) {
      await sel.selectOption({ label: wanted });
      if (log) log('Ownership selected: ' + wanted);
      return sel;
    }
  }
  throw new Error('Ownership dropdown option nahi mila: ' + wanted);
}

async function selectSowingDate(page, rawDate, log) {
  const target = parseDate(rawDate);
  const dateBox = page.getByRole('textbox', { name: /select date/i }).first();
  await dateBox.click();

  const weekday = WEEKDAYS[target.getDay()];
  const month = MONTHS[target.getMonth()];
  const day = target.getDate();
  const dayPattern = new RegExp(weekday + '.*' + month + '.*\\\\b0?' + day + '\\\\b', 'i');

  const dayBtn = page.getByRole('button', { name: dayPattern });
  if (await dayBtn.count()) {
    await dayBtn.first().click();
    if (log) log('Date selected: ' + rawDate);
    return;
  }

  const backwardBtn = page.getByRole('button', { name: /backward|previous/i });
  for (let i = 0; i < 15; i++) {
    if (!(await backwardBtn.count())) break;
    await backwardBtn.first().click();
    await page.waitForTimeout(150);
    if (await dayBtn.count()) {
      await dayBtn.first().click();
      if (log) log('Date selected: ' + rawDate);
      return;
    }
  }
}

async function fillKhata(page, khataNo, log) {
  const input = page.locator('input[name="Khata No"]').first();
  await input.click();
  await input.fill(String(khataNo));
}

async function fillKhasra(page, khasraNo, log) {
  const input = page.locator('input[name="Khasra No"]').first();
  await input.click();
  await input.fill(String(khasraNo));
}

async function clickVerify(page, log) {
  await page.getByRole('button', { name: 'Verify' }).first().click();
}

async function selectRadio(page, farmerName, log) {
  const allRadios = page.getByRole('radio');
  await allRadios.first().waitFor({ state: 'visible', timeout: 15000 });

  if (farmerName && String(farmerName).trim()) {
    const rawWanted = String(farmerName).trim();
    const wantedLower = rawWanted.toLowerCase();
    const wantedTokens = wantedLower.split(/\s+/).filter(t => t.length > 2);

    const popupSelectors = [
      '[class*="modal"] tr',
      '[role="dialog"] tr',
      '.modal-body tr',
      '.modal-content tr',
      'table tbody tr',
    ];

    for (const sel of popupSelectors) {
      const rows = page.locator(sel);
      const count = await rows.count();
      for (let i = 0; i < count; i++) {
        const row = rows.nth(i);
        const text = (await row.innerText().catch(() => '')).toLowerCase();
        const matchesAllTokens = wantedTokens.length > 0 && wantedTokens.every(token => text.includes(token));
        if (text.includes(wantedLower) || matchesAllTokens) {
          const radio = row.locator('input[type="radio"]');
          if (await radio.count() > 0) {
            await radio.first().click();
            if (log) log('Farmer matched & selected from popup: "' + rawWanted + '"');
            return;
          }
        }
      }
    }
  }

  await allRadios.first().check();
  if (log) log('Verification radio selected (first)');
}

async function clickPopupSubmit(page, log) {
  try {
    await page.getByText('Already Insured Area (Farmer)').waitFor({ state: 'visible', timeout: 8000 });
    const submitBtn = page.getByRole('button', { name: 'Submit' }).first();
    await submitBtn.waitFor({ state: 'visible', timeout: 5000 });
    await submitBtn.click();
    await page.getByText('Already Insured Area (Farmer)').waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(500);
  } catch {
    // Popup nahi aaya — continue
  }
}

async function clickAddCrop(page, log) {
  const btn = page.getByRole('button', { name: /Add Crop or Survey Number/i }).first();
  await btn.waitFor({ state: 'visible', timeout: 10000 });
  for (let i = 0; i < 15; i++) {
    if (!(await btn.isDisabled().catch(() => false))) break;
    await page.waitForTimeout(300);
  }
  await btn.click();
  if (log) log('+ Add Crop or Survey Number clicked');
  await page.waitForTimeout(1000);
}

async function clickSubmit(page, log) {
  const candidates = [
    page.getByRole('button', { name: /^Preview$/i }).last(),
    page.locator('button:has-text("Preview")').last(),
    page.getByRole('button', { name: /^Submit$/i }).last(),
    page.locator('button:has-text("Submit")').last(),
    page.locator('input[type="submit"]').last(),
    page.getByRole('button', { name: /Save|Proceed|Final/i }).last(),
  ];

  for (const btn of candidates) {
    if (await btn.count()) {
      const isVis = await btn.isVisible().catch(() => false);
      if (!isVis) continue;
      await btn.click();
      if (log) log('Preview / Submit button clicked successfully!');
      return;
    }
  }
  throw new Error('Final Submit / Preview button portal par nahi mila.');
}

async function processFarmerRow(page, row, isLastRow, log) {
  await ensureLocationSelected(page, row, log);
  const cropSel = await selectCrop(page, row.Crop, log);
  await selectSowingDate(page, row.SowingDateRaw, log);
  await selectOwnership(page, row.Ownership, cropSel, log);
  // PMFBY portal HTML swaps the field name attributes:
  // Visual "Plot No.*" is input[name="Khata No"] -> must receive row.KhasraNo
  // Visual "Khata No.*" is input[name="Khasra No"] -> must receive row.KhataNo
  await fillKhata(page, row.KhasraNo, log);
  await fillKhasra(page, row.KhataNo, log);
  await clickVerify(page, log);
  await page.waitForTimeout(1500);
  await selectRadio(page, row.FarmerName, log);
  await clickPopupSubmit(page, log);

  // Add verified row into the summary table, then open Preview on the last row
  await clickAddCrop(page, log);
  if (isLastRow) {
    await clickSubmit(page, log);
  }
}

module.exports = {
  processFarmerRow,
  ensureLocationSelected,
  selectCrop,
  selectOwnership,
  selectSowingDate,
  fillKhata,
  fillKhasra,
  clickVerify,
  selectRadio,
  clickPopupSubmit,
  clickAddCrop,
  clickSubmit,
};
`;

async function publish() {
  console.log('Encrypting core automation code with AES-256...');
  const { encrypted_code, iv } = encryptScript(coreAutomationCode);

  try {
    const { error } = await supabase.from('remote_scripts').upsert({
      version: '1.0.0',
      encrypted_code,
      iv,
      description: 'Initial production-ready cloud automation payload',
      created_at: new Date().toISOString(),
    }, { onConflict: 'version' });

    if (error) throw error;
    console.log('✅ Core script successfully published to Supabase remote_scripts!');
  } catch (err) {
    console.log('Note: Once you paste SUPABASE_URL in server/.env, run this file to publish to cloud.');
    console.log('Local encrypted preview ready.');
  }
}

publish();
