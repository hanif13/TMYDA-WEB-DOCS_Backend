// Thai text helpers for official documents: dates (พ.ศ.) and amounts in words (บาทถ้วน).

export const TH_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
export const TH_MONTHS_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

/**
 * "16 มิถุนายน 2567". Accepts a Date, an ISO date, a "yyyy-mm-dd" with either a พ.ศ. or ค.ศ. year,
 * or free text (returned as is, e.g. "15 - 17 มีนาคม 2568").
 */
export function thaiDate(value: unknown, fallback = ''): string {
    if (value instanceof Date && !isNaN(value.getTime())) {
        const d = new Date(value.toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }));
        return `${d.getDate()} ${TH_MONTHS[d.getMonth()]} ${d.getFullYear() + 543}`;
    }
    if (typeof value !== 'string' || !value.trim()) return fallback;
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
    if (!m) return value.trim();
    const year = Number(m[1]);
    return `${Number(m[3])} ${TH_MONTHS[Number(m[2]) - 1]} ${year > 2400 ? year : year + 543}`;
}

/** Current พ.ศ. year (Bangkok time). */
export const thaiYearNow = () => Number(new Date().toLocaleString('en-US', { timeZone: 'Asia/Bangkok', year: 'numeric' })) + 543;

/** Parse "1,250.50" / 1250.5 / "" → number (0 when empty or invalid). */
export function num(v: unknown): number {
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    const n = Number(String(v ?? '').replace(/[,\s]/g, ''));
    return Number.isFinite(n) ? n : 0;
}

/** 96000 → "96,000"; keeps up to 2 decimals. */
export const money = (v: unknown) => num(v).toLocaleString('th-TH', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

const DIGITS = ['ศูนย์', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'];
const PLACES = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน'];

/** Read a whole number below one million (Thai counting rules: เอ็ด, ยี่สิบ). */
function readSixDigits(n: number): string {
    const s = String(n);
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const d = Number(s[i]);
        const place = s.length - i - 1;
        if (d === 0) continue;
        if (place === 0 && d === 1 && s.length > 1) out += 'เอ็ด';
        else if (place === 1 && d === 1) out += 'สิบ';
        else if (place === 1 && d === 2) out += 'ยี่สิบ';
        else out += DIGITS[d] + PLACES[place];
    }
    return out;
}

function readInteger(n: number): string {
    if (n === 0) return 'ศูนย์';
    let out = '';
    const millions = Math.floor(n / 1_000_000);
    const rest = n % 1_000_000;
    if (millions > 0) out += readInteger(millions) + 'ล้าน';
    if (rest > 0) out += readSixDigits(rest);
    return out;
}

/** 96000 → "เก้าหมื่นหกพันบาทถ้วน"; 1820.5 → "หนึ่งพันแปดร้อยยี่สิบบาทห้าสิบสตางค์" */
export function bahtText(v: unknown): string {
    const n = Math.round(num(v) * 100);
    const baht = Math.floor(Math.abs(n) / 100);
    const satang = Math.abs(n) % 100;
    const sign = n < 0 ? 'ลบ' : '';
    return satang === 0 ? `${sign}${readInteger(baht)}บาทถ้วน` : `${sign}${baht ? readInteger(baht) + 'บาท' : ''}${readInteger(satang)}สตางค์`;
}
