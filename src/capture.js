'use strict';
/**
 * Captures the requested map viewers, centered on a point and showing at least a
 * given ground width x height, and writes them as one letter-landscape PDF.
 *
 * Input:  env JOB         encrypted job (see crypto.js), JSON:
 *                         { ref, maps: ["cpn","lrp"] | ["lrh408"] | ..., lat, lon, widthMi, heightMi }
 *         env WEBMAP_KEY  shared secret
 * Output: out/result.enc  encrypted PDF bytes, or
 *         out/error.enc   encrypted UTF-8 error message (exit code 1)
 *
 * Nothing about the job (location, size) is printed to the log.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { encrypt, decrypt } = require('./crypto');
const VIEWERS = require('./viewers');

const MI = 1609.344;
const MPP_PER_SCALE = 0.0254 / 96; // metres per CSS pixel at scale 1, 96 dpi
const WINDOWS = [[1600, 1200], [1800, 1350], [2000, 1500]]; // all 4:3, like a 10 x 7.5 in page
const OUT = path.join(__dirname, '..', 'out');

function log(msg) { console.log(new Date().toISOString().slice(11, 19) + ' ' + msg); }

function readJob(key) {
  const job = JSON.parse(decrypt(key, process.env.JOB).toString('utf8'));
  const num = (v, lo, hi, name) => { const n = Number(v); if (!isFinite(n) || n < lo || n > hi) throw new Error('Job field ' + name + ' is out of range.'); return n; };
  job.lat = num(job.lat, 36, 42, 'lat');
  job.lon = num(job.lon, -84, -76, 'lon');
  job.widthMi = num(job.widthMi, 1, 300, 'widthMi');
  job.heightMi = num(job.heightMi, 1, 300, 'heightMi');
  if (!Array.isArray(job.maps) || !job.maps.length || job.maps.some(m => !VIEWERS[m])) throw new Error('Job lists an unknown map.');
  return job;
}

function proxyFromEnv() {
  const v = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (!v) return undefined;
  const u = new URL(v);
  return { server: u.protocol + '//' + u.host, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
}

/** Ground size the map must show, in Web Mercator metres at this latitude. */
function requiredMerc(job) {
  const k = Math.cos(job.lat * Math.PI / 180);
  return { w: job.widthMi * MI / k, h: job.heightMi * MI / k };
}

// ---- In-page helpers (run inside the browser) ----

/** Positions a MapView, waits for it to finish drawing and reports what it shows. */
async function positionInPage(args) {
  const { job, scale, layers, viewSource } = args;
  let v;
  if (viewSource === 'exb') {
    const all = window._mapViewManager.getAllJimuMapViews();
    v = (Array.isArray(all) ? all : Object.values(all))[0].view;
  } else {
    const find = root => { for (const el of root.querySelectorAll('*')) { if (el.tagName === 'ARCGIS-MAP') return el; if (el.shadowRoot) { const f = find(el.shadowRoot); if (f) return f; } } return null; };
    v = find(document).view;
  }
  await v.when();
  const missing = (layers || []).filter(rule => !v.map.allLayers.find(x => x.title === rule.title)).map(rule => rule.title);
  if (missing.length) throw new Error('Layer not found in the viewer (renamed?): ' + missing.join(', '));
  (layers || []).forEach(rule => {
    const l = v.map.allLayers.find(x => x.title === rule.title);
    l.visible = rule.visible;
    if (rule.children && l.layers) l.layers.forEach(c => { c.visible = rule.children[c.title] !== undefined ? rule.children[c.title] : !!rule.children['*']; });
  });
  if (viewSource === 'exb') v.constraints.snapToZoom = false;
  await v.goTo({ center: [job.lon, job.lat], scale }, { animate: false });
  const settle = () => new Promise(r => {
    let quiet = 0;
    const h = setInterval(() => { quiet = v.updating ? 0 : quiet + 1; if (quiet >= 4) { clearInterval(h); r(); } }, 500);
    setTimeout(() => { clearInterval(h); r(); }, 90000);
  });
  await settle();
  const e = v.extent, R = 6378137;
  const lat = (2 * Math.atan(Math.exp((e.ymin + e.ymax) / 2 / R)) - Math.PI / 2) * 180 / Math.PI;
  return { scale: v.scale, width: v.width, height: v.height, mercW: e.xmax - e.xmin, mercH: e.ymax - e.ymin,
    lat, lon: (e.xmin + e.xmax) / 2 / R * 180 / Math.PI };
}

// ---- Viewer kinds ----

async function captureExb(page, viewer, job) {
  await page.setViewportSize({ width: WINDOWS[0][0], height: WINDOWS[0][1] });
  const url = viewer.url + '#' + viewer.mapWidget + '=center:' + encodeURIComponent(job.lon + ',' + job.lat + ',4326');
  await page.goto(url, { waitUntil: 'networkidle', timeout: 180000 }).catch(() => {});
  await page.waitForFunction(() => {
    const m = window._mapViewManager; if (!m) return false;
    const all = m.getAllJimuMapViews(); const j = (Array.isArray(all) ? all : Object.values(all))[0];
    return !!(j && j.view && j.view.ready);
  }, null, { timeout: 120000 });
  if (viewer.disclaimerButton) {
    const b = page.getByRole('button', { name: viewer.disclaimerButton, exact: true });
    if (await b.count()) { await b.first().click(); log('disclaimer cleared'); }
  }
  const size = await page.evaluate(() => {
    const all = window._mapViewManager.getAllJimuMapViews(); const v = (Array.isArray(all) ? all : Object.values(all))[0].view;
    return { w: v.width, h: v.height };
  });
  const req = requiredMerc(job);
  const scale = Math.max(req.w / size.w, req.h / size.h) / MPP_PER_SCALE;
  return page.evaluate(positionInPage, { job, scale, layers: viewer.layers, viewSource: 'exb' });
}

/** ArcGIS Dashboards keep the map on whole zoom levels; size the 4:3 window and side panels to fit one. */
async function captureDashboard(page, viewer, job) {
  const req = requiredMerc(job);
  const mapView = page.locator('arcgis-map').first();
  const gutterXs = async () => {
    const xs = [];
    for (const g of await page.locator('dashboards-layout-gutter').all()) { const b = await g.boundingBox(); if (b) xs.push(b.x + b.width / 2); }
    return xs.sort((a, b) => a - b);
  };
  const drag = async (fromX, toX, winH) => {
    if (Math.abs(fromX - toX) < 2) return;
    const y = Math.round(winH / 2);
    await page.mouse.move(fromX, y); await page.mouse.down();
    await page.mouse.move((fromX + toX) / 2, y, { steps: 5 }); await page.mouse.move(toX, y, { steps: 5 });
    await page.mouse.up(); await page.waitForTimeout(700);
  };
  const viewInfo = () => mapView.evaluate(el => ({ w: el.view.width, h: el.view.height,
    lods: (el.view.constraints.effectiveLODs || []).map(l => l.scale) }));

  await page.setViewportSize({ width: WINDOWS[0][0], height: WINDOWS[0][1] });
  await page.goto(viewer.url, { waitUntil: 'networkidle', timeout: 180000 }).catch(() => {});
  await mapView.waitFor({ state: 'attached', timeout: 120000 });
  await page.waitForFunction(() => {
    const find = root => { for (const el of root.querySelectorAll('*')) { if (el.tagName === 'ARCGIS-MAP') return el; if (el.shadowRoot) { const f = find(el.shadowRoot); if (f) return f; } } return null; };
    const m = find(document); return !!(m && m.view && m.view.ready);
  }, null, { timeout: 120000 });
  const g0 = await gutterXs();
  if (g0.length !== 2) throw new Error('The dashboard layout changed: expected 2 side-panel handles, found ' + g0.length + '.');
  const defaults = { left: g0[0] / WINDOWS[0][0], right: (WINDOWS[0][0] - g0[1]) / WINDOWS[0][0] };

  // For each 4:3 window, with both panels at their narrowest: the closest whole zoom level that fits.
  const options = [];
  for (const [ww, wh] of WINDOWS) {
    await page.setViewportSize({ width: ww, height: wh }); await page.waitForTimeout(1200);
    let g = await gutterXs();
    await drag(g[0], viewer.minLeftPanel, wh);
    g = await gutterXs();
    await drag(g[1], ww - viewer.minRightPanel, wh);
    const info = await viewInfo();
    const need = Math.max(req.w / info.w, req.h / info.h) / MPP_PER_SCALE;
    const fit = info.lods.filter(s => s >= need * 0.999).sort((a, b) => a - b)[0];
    options.push({ ww, wh, fit, maxW: info.w });
  }
  const best = Math.min(...options.filter(o => o.fit).map(o => o.fit));
  if (!isFinite(best)) throw new Error('No zoom level of the dashboard map covers the requested area.');
  const pick = options.find(o => o.fit === best); // smallest window that reaches the closest level

  // Use that window; give back to the panels any width the map doesn't need (left first, then right).
  await page.setViewportSize({ width: pick.ww, height: pick.wh }); await page.waitForTimeout(1200);
  let g = await gutterXs();
  await drag(g[0], viewer.minLeftPanel, pick.wh);
  g = await gutterXs();
  await drag(g[1], pick.ww - viewer.minRightPanel, pick.wh);
  const needW = Math.ceil(req.w / (best * MPP_PER_SCALE)) + 12;
  let spare = Math.max(0, pick.maxW - needW);
  const leftGive = Math.min(spare, Math.max(0, defaults.left * pick.ww - viewer.minLeftPanel));
  g = await gutterXs();
  await drag(g[0], g[0] + leftGive, pick.wh);
  spare -= leftGive;
  const rightGive = Math.min(spare, Math.max(0, defaults.right * pick.ww - viewer.minRightPanel));
  g = await gutterXs();
  await drag(g[1], g[1] - rightGive, pick.wh);
  log('dashboard window ' + pick.ww + 'x' + pick.wh);
  return page.evaluate(positionInPage, { job, scale: best, viewSource: 'dashboard' });
}

/** Refuses a capture that is off center or shows less than the requested area. */
function checkView(shown, job) {
  const k = Math.cos(shown.lat * Math.PI / 180);
  const groundW = shown.mercW * k / MI, groundH = shown.mercH * k / MI;
  if (Math.abs(shown.lat - job.lat) > 0.001 || Math.abs(shown.lon - job.lon) > 0.001) throw new Error('The map did not center on the requested point.');
  if (groundW < job.widthMi * 0.995 || groundH < job.heightMi * 0.995) throw new Error('The map shows less than the requested area.');
  return { groundW, groundH };
}

// ---- PDF (letter landscape, 0.5 in margins) ----

async function buildPdf(pages) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 792, H = 612, M = 36, CAPTION = 22;
  for (const p of pages) {
    const page = pdf.addPage([W, H]);
    const img = await pdf.embedJpg(p.jpeg);
    const boxW = W - 2 * M, boxH = H - 2 * M - CAPTION;
    const s = Math.min(boxW / img.width, boxH / img.height);
    const iw = img.width * s, ih = img.height * s;
    const x = (W - iw) / 2, y = M + CAPTION + (boxH - ih);
    page.drawImage(img, { x, y, width: iw, height: ih });
    page.drawRectangle({ x, y, width: iw, height: ih, borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 0.5 });
    page.drawText(p.title, { x, y: M + 11, size: 8.5, font: bold, color: rgb(0.1, 0.1, 0.1) });
    const line = p.url + '   |   Viewed ' + p.capturedAt + '   |   Scale 1:' + Math.round(p.scale).toLocaleString('en-US') +
      '   |   Area shown ' + p.groundW.toFixed(1) + ' x ' + p.groundH.toFixed(1) + ' mi';
    let size = 6.5;
    while (size > 4.5 && font.widthOfTextAtSize(line, size) > iw) size -= 0.25;
    page.drawText(line, { x, y: M + 1, size, font, color: rgb(0.3, 0.3, 0.3) });
  }
  pdf.setTitle('USACE Webmap');
  pdf.setProducer('webmap-capture');
  pdf.setCreator('webmap-capture');
  return Buffer.from(await pdf.save());
}

function easternNow() {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date());
}

async function main() {
  const key = process.env.WEBMAP_KEY;
  fs.mkdirSync(OUT, { recursive: true });
  let browser;
  try {
    const job = readJob(key);
    log('job read: ' + job.maps.length + ' map(s)');
    browser = await chromium.launch({ proxy: proxyFromEnv(), args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
    const pages = [];
    for (const [i, name] of job.maps.entries()) {
      const viewer = VIEWERS[name];
      const context = await browser.newContext({ viewport: { width: WINDOWS[0][0], height: WINDOWS[0][1] } });
      const page = await context.newPage();
      const shown = viewer.kind === 'exb' ? await captureExb(page, viewer, job) : await captureDashboard(page, viewer, job);
      const ground = checkView(shown, job);
      await page.waitForTimeout(1500);
      const jpeg = await page.screenshot({ type: 'jpeg', quality: 85, timeout: 120000 });
      pages.push({ jpeg, title: viewer.title, url: viewer.url, capturedAt: easternNow(), scale: shown.scale, groundW: ground.groundW, groundH: ground.groundH });
      log('page ' + (i + 1) + ' of ' + job.maps.length + ' captured (' + name + ')');
      await context.close();
    }
    const pdfBytes = await buildPdf(pages);
    fs.writeFileSync(path.join(OUT, 'result.enc'), encrypt(key, pdfBytes));
    log('done: ' + pages.length + ' page(s)');
  } catch (e) {
    const msg = (e && e.message ? e.message : String(e)).split('\n')[0];
    try { fs.writeFileSync(path.join(OUT, 'error.enc'), encrypt(key, msg)); } catch (_) { /* no key: nothing to write */ }
    console.log('Capture failed (details are in the encrypted result).');
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
  }
}

if (require.main === module) main();
module.exports = { requiredMerc, checkView, buildPdf };
