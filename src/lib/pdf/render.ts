// HTML → PDF with headless Chrome (puppeteer-core). Chrome lays out Thai text correctly
// (vowel/tone mark placement and word breaking), which plain PDF libraries do not.
// Server: Chromium from apt (/usr/bin/chromium). Local: CHROME_PATH or the installed Google Chrome.
import fs from 'fs';
import path from 'path';
import puppeteer, { Browser } from 'puppeteer-core';
import { signOwnFileLinks } from '../file-storage';

const ASSETS = path.join(__dirname, '..', '..', '..', 'assets', 'pdf');

function chromePath() {
    const candidates = [
        process.env.CHROME_PATH,
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ].filter((p): p is string => !!p);
    const found = candidates.find(p => fs.existsSync(p));
    if (!found) throw new Error('Chrome/Chromium not found — set CHROME_PATH');
    return found;
}

let browser: Promise<Browser> | null = null;
function getBrowser() {
    if (!browser) {
        browser = puppeteer.launch({
            executablePath: chromePath(),
            headless: true,
            args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
        });
        browser.then(b => b.on('disconnected', () => { browser = null; })).catch(() => { browser = null; });
    }
    return browser;
}

// ─── Assets (read once) ───────────────────────────────────────
const cache = new Map<string, string>();
function asset(name: string, mime: string) {
    if (!cache.has(name)) {
        const file = path.join(ASSETS, name);
        cache.set(name, fs.existsSync(file) ? `data:${mime};base64,${fs.readFileSync(file).toString('base64')}` : '');
    }
    return cache.get(name)!;
}

export type Letterhead = 'tmyda' | 'group' | 'none';
const LETTERHEAD: Record<Exclude<Letterhead, 'none'>, () => string> = {
    tmyda: () => asset('letterhead-tmyda.jpg', 'image/jpeg'),
    group: () => asset('letterhead-group.png', 'image/png'),
};

/** @font-face rules for TH SarabunPSK (DIP & SIPA national font, license in assets/pdf). */
export function fontFaces() {
    const faces: [string, number, string][] = [
        ['THSarabunPSK.ttf', 400, 'normal'], ['THSarabunPSK-Bold.ttf', 700, 'normal'],
        ['THSarabunPSK-Italic.ttf', 400, 'italic'], ['THSarabunPSK-BoldItalic.ttf', 700, 'italic'],
    ];
    return faces
        .map(([file, weight, style]) => [asset(file, 'font/ttf'), weight, style] as const)
        .filter(([src]) => src)
        .map(([src, weight, style]) => `@font-face{font-family:'TH SarabunPSK';src:url(${src}) format('truetype');font-weight:${weight};font-style:${style};}`)
        .join('\n');
}

export type PageOptions = {
    letterhead: Letterhead;
    /** cm: top, right, bottom, left */
    margins: [number, number, number, number];
    /** height of the letterhead band in cm (drawn inside the top margin) */
    letterheadHeight?: number;
    pageNumbers?: boolean;
};

export async function renderPdf(bodyHtml: string, opts: PageOptions): Promise<Buffer> {
    const [top, right, bottom, left] = opts.margins;
    const lh = opts.letterhead === 'none' ? '' : LETTERHEAD[opts.letterhead]();
    const html = `<!doctype html><html lang="th"><head><meta charset="utf-8"><style>
${fontFaces()}
@page { size: A4; margin: ${top}cm ${right}cm ${bottom}cm ${left}cm; }
${BASE_CSS}
</style></head><body>${bodyHtml}</body></html>`;

    const b = await getBrowser();
    const page = await b.newPage();
    try {
        // signatures live in a private folder: give the browser signed links instead of /files URLs
        await page.setContent(await signOwnFileLinks(html), { waitUntil: 'load', timeout: 60_000 });
        // Wait for fonts and for every image (signatures, photos) to finish or fail.
        // (a string, so the TypeScript build does not rewrite it into helpers missing in the page)
        await page.evaluate(`Promise.all([document.fonts.ready, ...Array.from(document.images).map(img =>
            img.complete ? null : new Promise(r => { img.onload = img.onerror = r; }))])`);
        const header = lh
            ? `<div style="margin:0;padding:0;width:100%;height:${opts.letterheadHeight ?? 3.8}cm;-webkit-print-color-adjust:exact;">
                 <img src="${lh}" style="display:block;width:21cm;height:auto;margin:0;" /></div>`
            : '<span></span>';
        const footer = opts.pageNumbers
            ? `<div style="width:100%;font-size:12pt;font-family:'TH SarabunPSK',sans-serif;text-align:right;padding:0 ${right}cm 0.6cm 0;"><span class="pageNumber"></span></div>`
            : '<span></span>';
        const pdf = await page.pdf({
            format: 'A4',
            printBackground: true,
            displayHeaderFooter: true,
            headerTemplate: `<style>#header,#footer{padding:0!important;margin:0!important;}</style>${header}`,
            footerTemplate: footer,
            margin: { top: `${top}cm`, right: `${right}cm`, bottom: `${bottom}cm`, left: `${left}cm` },
        });
        return Buffer.from(pdf);
    } finally {
        await page.close();
    }
}

// Shared document styles. 1 tab = 1.27cm (Word default); 16pt TH SarabunPSK, single spacing;
// "ขนาด 8" gaps = 8pt after a paragraph.
const BASE_CSS = `
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: 'TH SarabunPSK', 'Thonburi', sans-serif; font-size: 16pt; line-height: 1.12; color: #000;
  -webkit-print-color-adjust: exact; print-color-adjust: exact; }
p { margin: 0; }
.gap8 { margin-bottom: 8pt; } .gap16 { margin-bottom: 16pt; } .gap24 { margin-bottom: 24pt; }
.b { font-weight: 700; } .center { text-align: center; } .right { text-align: right; }
.justify { text-align: justify; text-justify: inter-character; }
.indent { text-indent: 1.27cm; }
.tab { display: inline-block; width: 1.27cm; }
.row { display: flex; } .row > .label { flex: none; } .row > .value { flex: 1; min-width: 0; }
.at-tab7 { margin-left: 8.89cm; }
.sign { display: flex; flex-direction: column; align-items: center; text-align: center; }
.sign .sig { height: 2cm; display: flex; align-items: flex-end; justify-content: center; }
.sign .sig img { max-height: 1.85cm; max-width: 5.5cm; object-fit: contain; }
table { border-collapse: collapse; width: 100%; }
td, th { border: 1px solid #000; padding: 2pt 6pt; vertical-align: top; font-size: 16pt; }
th { background: #d9d9d9; font-weight: 700; text-align: center; vertical-align: middle; }
td.num { text-align: right; white-space: nowrap; } td.c { text-align: center; }
tr { break-inside: avoid; }
.page-break { break-before: page; }
.keep { break-inside: avoid; }
.draft { position: fixed; top: 38%; left: 0; right: 0; text-align: center; font-size: 110pt; font-weight: 700;
  color: rgba(200, 0, 0, 0.12); transform: rotate(-28deg); z-index: 100; pointer-events: none; }
.photos { display: grid; grid-template-columns: 1fr 1fr; gap: 8pt; }
.photos img { width: 100%; height: 6cm; object-fit: cover; border: 1px solid #999; }
/* one evidence image per page, whole image visible (A4 form page leaves ~22.8cm × 15.9cm) */
.evidence-full { display: flex; flex-direction: column; align-items: center; gap: 8pt; break-inside: avoid; }
.evidence-full img { display: block; width: 100%; height: 20.5cm; object-fit: contain; }
`;
