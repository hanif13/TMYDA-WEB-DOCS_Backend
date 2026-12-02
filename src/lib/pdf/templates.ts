// ============================================================
// Official document templates (HTML) for every request type in "ส่งคำขอเอกสาร".
// Layout follows the organisation's Word templates (ตัวอย่างเอกสาร):
//   TH SarabunPSK 16pt · single spacing · 8pt after paragraphs · 1 tab = 1.27cm ·
//   date / closing / signature at 7 tabs (8.89cm) · first-line indent 1 tab.
// ============================================================
import type { PageOptions } from './render';
import { TH_MONTHS_SHORT, bahtText, money, num, thaiDate, thaiYearNow } from './thai';

export type Person = { name: string; position?: string | null; signatureUrl?: string | null; date?: Date | string | null };
export type Approval = { role: string; person: Person | null };

export type DocInput = {
    type: string;                  // request type id (e.g. "budget_claim") or its Thai label
    fields: Record<string, any>;
    docNo?: string | null;         // shown after "ที่" / "ฉบับที่"
    issuedAt?: Date | null;        // date printed on the document (defaults to today)
    draft?: boolean;               // adds a "ร่าง" watermark
    signer?: Person | null;        // signer of letters / announcements / orders
    requester?: Person | null;     // writer of budget documents and projects
    approvals?: Approval[];        // approval boxes (budget claim, budget report, project)
    evidence?: string[];           // e.g. transfer slips, added as the last page
};

export type Built = { html: string; page: PageOptions };

// ─── Type ids ↔ Thai labels (DocumentRequest.requestType stores the label) ───
export const DOC_TYPES: Record<string, string> = {
    project_doc: 'ใบโครงการ',
    small_project: 'ใบโครงการขนาดเล็ก',
    final_report: 'รายงานผลการดำเนินโครงการ',
    announcement: 'เอกสารประกาศต่าง ๆ',
    appointment: 'เอกสารคำสั่งแต่งตั้ง',
    budget_claim: 'เอกสารเบิกงบประมาณ',
    budget_report: 'เอกสารรายงานงบประมาณ',
    invite_committee: 'เอกสารเชิญเข้าร่วมโครงการสำหรับคณะกรรมการ',
    cert_conduct: 'เอกสารรับรองความประพฤติ',
    invite_external: 'เอกสารเชิญเข้าร่วมโครงการสำหรับบุคคลภายนอกองค์กร',
    invite_speaker: 'เอกสารเชิญเป็นวิทยากร',
    permission_parent: 'เอกสารขออนุญาตผู้ปกครอง',
    permission_school: 'เอกสารขออนุญาตโรงเรียน/มหาวิทยาลัย',
    request_support: 'เอกสารขอความอนุเคราะห์',
};
export const typeId = (t: string) => (DOC_TYPES[t] ? t : Object.keys(DOC_TYPES).find(k => DOC_TYPES[k] === t) ?? t);

// ─── Small helpers ────────────────────────────────────────────
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
/** Escaped text: tabs become 1.27cm stops, line breaks are kept. */
const txt = (v: unknown) => esc(v).replace(/\t/g, '<span class="tab"></span>').replace(/\r?\n/g, '<br>');
const list = (v: unknown): any[] => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : []);
const strs = (v: unknown) => list(v).map(x => String(x ?? '').trim()).filter(Boolean);
const firstImage = (v: unknown) => list(v).find(x => typeof x === 'string' && /^(https?:|data:image)/.test(x)) as string | undefined;
const img = (src?: string | null) => (src ? `<img src="${esc(src)}" alt="">` : '');

/** "นพ.อีระฟาน หะยีอีแต ผู้อำนวยการกลุ่มฟิตยะตุลฮัก" → name + position */
const POSITION_WORDS = /(ผู้อำนวยการ|นายกสมาคม|อุปนายก|ประธาน|รองประธาน|เลขานุการ|เลขาธิการ|หัวหน้า|ผู้จัดการ|กรรมการ|เหรัญญิก)/;
export function splitSigner(raw: unknown, position?: unknown): Person {
    const s = String(raw ?? '').trim();
    if (position) return { name: s, position: String(position) };
    const m = POSITION_WORDS.exec(s);
    if (m && m.index > 0) return { name: s.slice(0, m.index).trim(), position: s.slice(m.index).trim() };
    return { name: s, position: '' };
}

const nameInParens = (p?: Person | null) => (p?.name ? `(${esc(p.name.replace(/^\(|\)$/g, ''))})` : '(........................................)');

/** Signature block: optional closing line, signature image, (name), position, optional date. */
function signBlock(p: Person | null | undefined, opts: { closing?: string; label?: string; withDate?: boolean; dotted?: boolean } = {}) {
    return `<div class="sign keep">
  ${opts.closing ? `<p class="gap16">${esc(opts.closing)}</p>` : ''}
  <div class="sig">${img(p?.signatureUrl)}</div>
  ${opts.dotted || opts.label ? `<p>${opts.dotted ? '........................................' : ''}${opts.label ? ` ${esc(opts.label)}` : ''}</p>` : ''}
  <p>${nameInParens(p)}</p>
  ${p?.position ? `<p>${txt(p.position)}</p>` : ''}
  ${opts.withDate && p?.date ? `<p>${esc(thaiDate(p.date instanceof Date ? p.date : String(p.date)))}</p>` : ''}
</div>`;
}

/** Approver boxes, two per row (ผู้ตรวจ / ผู้อนุมัติ …); an odd last box is centred under the others. */
function approvalTable(items: Approval[]) {
    if (!items.length) return '';
    const pairs = items.slice(0, items.length - (items.length % 2));
    const lone = items.length % 2 ? items[items.length - 1] : null;
    const cell = (a: Approval) => `<td style="width:50%;text-align:center;padding:6pt">
        <p>${esc(a.role)}</p>${signBlock(a.person, { dotted: true, withDate: true })}</td>`;
    const rows: string[] = [];
    for (let i = 0; i < pairs.length; i += 2) rows.push(`<tr class="keep">${cell(pairs[i])}${cell(pairs[i + 1])}</tr>`);
    return `${rows.length ? `<table style="margin-top:12pt">${rows.join('')}</table>` : ''}
${lone ? `<table class="keep" style="width:50%;margin:${rows.length ? '-1px' : '12pt'} auto 0"><tr>${cell(lone).replace('width:50%;', '')}</tr></table>` : ''}`;
}

/** Last page with evidence images (transfer slips). */
function evidencePage(urls: string[] | undefined, title = 'หลักฐานการโอนเงิน') {
    const imgs = (urls ?? []).filter(u => /^(https?:|data:image)/.test(u));
    if (!imgs.length) return '';
    return `<div class="page-break"></div><p class="center b gap8">${esc(title)}</p>
<div class="photos" style="grid-template-columns:1fr">${imgs.map(u => /\.pdf($|\?)/i.test(u)
        ? `<p>ไฟล์แนบ: ${esc(u)}</p>`
        : `<img src="${esc(u)}" alt="" style="height:auto;max-height:20cm;object-fit:contain;border:0">`).join('')}</div>`;
}

/** "ที่ / เรื่อง / เรียน" style row with the value aligned at the next tab stop. */
const labelRow = (label: string, value: string, labelWidth = 1.27, cls = 'gap8') =>
    `<div class="row ${cls}"><div class="label" style="width:${labelWidth}cm">${esc(label)}</div><div class="value">${value}</div></div>`;

const paragraphs = (items: unknown, cls = 'indent justify gap8') => strs(items).map(p => `<p class="${cls}">${txt(p)}</p>`).join('');
/** A list field as "7.1 …, 7.2 …". Text saved before the field became a list is split at line breaks. */
const numberedList = (value: unknown, n: number | string) => {
    const items = Array.isArray(value) ? strs(value) : String(value ?? '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    return `<div class="gap8">${items.map((x, i) => `<p style="padding-left:1.27cm">${items.length > 1 ? `${n}.${i + 1} ` : ''}${txt(x)}</p>`).join('') || '<p style="padding-left:1.27cm">-</p>'}</div>`;
};

/** Registry numbers already carry their prefix ("ที่ สพยท. 050/2569"); add "ที่" only when missing. */
const thiNo = (docNo?: string | null) => (docNo ? (/^ที่/.test(docNo.trim()) ? docNo.trim() : `ที่ ${docNo.trim()}`) : `ที่ สพยท. ......../${thaiYearNow()}`);
/** "ประกาศหรือคำสั่งที่ 007/2569" → "007/2569" */
const shortNo = (docNo?: string | null) => (docNo ? (/(\d+\/\d{4})\s*$/.exec(docNo)?.[1] ?? docNo) : `......../${thaiYearNow()}`);

const draftMark = (d?: boolean) => (d ? '<div class="draft">ร่าง</div>' : '');

const LETTER_PAGE: PageOptions = { letterhead: 'tmyda', margins: [4.62, 2.21, 2.54, 2.54], pageNumbers: false };
const ORDER_PAGE: PageOptions = { letterhead: 'group', margins: [4.0, 2.98, 1.64, 2.25], pageNumbers: false };
const FORM_PAGE: PageOptions = { letterhead: 'tmyda', margins: [4.3, 2.54, 2.54, 2.54], pageNumbers: true };

// ─── Letters (ขอความอนุเคราะห์, เชิญ, ขออนุญาต, รับรอง) ────────
function letter(input: DocInput): Built {
    const f = input.fields;
    const signer = input.signer ?? splitSigner(f.signer, f.position);
    if (!input.signer && firstImage(f.signature)) signer.signatureUrl = firstImage(f.signature);
    const to = strs(f.to);
    const id = typeId(input.type);
    const attachments = String(f.attachments ?? '').trim();
    const invitees = list(f.inviteeList).filter((r: any) => r && (r.name || r.school));

    const body = `${draftMark(input.draft)}
<p class="gap8">${esc(thiNo(input.docNo))}</p>
<p class="at-tab7 gap8">${esc(thaiDate(input.issuedAt ?? new Date()))}</p>
${labelRow('เรื่อง', txt(f.subject))}
${labelRow('เรียน', to.length ? to.map(txt).join('<br>') : '')}
${attachments ? labelRow('สิ่งที่แนบมาด้วย', txt(attachments), 2.54) : ''}
${paragraphs(f.paragraphs)}
${f.conclusion ? `<p class="indent justify gap8">${txt(f.conclusion)}</p>` : ''}
<p class="indent gap16">${id === 'permission_parent' ? 'จึงเรียนมาเพื่อทราบและพิจารณา' : id === 'cert_conduct' ? 'จึงเรียนมาเพื่อโปรดทราบ' : 'จึงเรียนมาเพื่อโปรดทราบและพิจารณา'}</p>
<div class="at-tab7" style="margin-left:6.6cm;width:7.6cm">${signBlock(signer, { closing: 'ขอแสดงความนับถือ' })}</div>
${f.contact ? `<p style="margin-top:16pt">${txt(f.contact)}</p>` : ''}
${invitees.length ? `<div class="page-break"></div><p class="center b gap8">รายชื่อผู้ขออนุญาตเชิญ</p>
<table><tr><th style="width:1.2cm">ที่</th><th>ชื่อ-นามสกุล</th><th>โรงเรียน/มหาวิทยาลัย</th><th style="width:3cm">ชั้นการศึกษา</th></tr>
${invitees.map((r: any, i: number) => `<tr><td class="c">${i + 1}</td><td>${txt(r.name)}</td><td>${txt(r.school)}</td><td class="c">${txt(r.grade)}</td></tr>`).join('')}</table>` : ''}
${id === 'permission_parent' ? parentConsentSlip() : ''}`;
    return { html: body, page: LETTER_PAGE };
}

function parentConsentSlip() {
    return `<div class="keep" style="margin-top:20pt;border-top:1px dashed #000;padding-top:10pt">
<p class="center b gap8">แบบแสดงความยินยอมของผู้ปกครอง</p>
<p class="gap8">ข้าพเจ้า (นาย/นาง/นางสาว)..................................................................................... ผู้ปกครองของ</p>
<p class="gap8">..................................................................... หมายเลขโทรศัพท์ผู้ปกครอง.......................................</p>
<p class="indent">☐ อนุญาตให้เข้าร่วม</p><p class="indent gap16">☐ ไม่อนุญาตให้เข้าร่วม</p>
<div style="margin-left:7.62cm;width:7.6cm" class="sign"><p>ลงชื่อ........................................ผู้ปกครอง</p><p>(........................................)</p></div></div>`;
}

// ─── Announcements & orders (ประกาศ / คำสั่งแต่งตั้ง) ──────────
function announcement(input: DocInput, kind: 'announcement' | 'appointment'): Built {
    const f = input.fields;
    const signer = input.signer ?? splitSigner(f.signer);
    if (!input.signer && firstImage(f.signature)) signer.signatureUrl = firstImage(f.signature);
    const issuer = signer.position ? signer.position.replace(/^ผู้อำนวยการกลุ่มฟิตยะตุลฮัก.*/, 'ผู้อำนวยการกลุ่มฟิตยะตุลฮัก') : 'สมาคมพัฒนาเยาวชนมุสลิมไทย (สพยท.)';
    const heading = kind === 'appointment' ? `คำสั่ง${issuer}` : `ประกาศ${issuer}`;
    const appointees = list(f.appointees).filter((a: any) => a && a.name);
    const details = list(f.details);
    const date = thaiDate(f.date || input.issuedAt || new Date());

    let headingNo = 0;
    const detailHtml = details.map((d: any) => {
        if (typeof d === 'string') return `<p class="indent justify gap8">${txt(d)}</p>`;
        if (d?.type === 'list') {
            const points = strs(d.items ?? d.value);
            const title = String(d.title ?? '').trim();
            if (!title) return `<div class="gap8" style="padding-left:1.27cm">${points.map((x, i) => `<p>${i + 1}. ${txt(x)}</p>`).join('')}</div>`;
            const n = ++headingNo;
            return `<div class="gap8"><p class="b" style="padding-left:1.27cm">${n}. ${txt(title)}</p>${points.map((x, i) => `<p style="padding-left:2.54cm">${n}.${i + 1} ${txt(x)}</p>`).join('')}</div>`;
        }
        if (d?.type === 'budget') return budgetLines(d.items ?? d.value);
        return `<p class="indent justify gap8">${txt(d?.text ?? d?.value ?? '')}</p>`;
    }).join('');

    const body = `${draftMark(input.draft)}
<p class="center b">${esc(heading)}</p>
<p class="center b">(ฉบับที่ ${esc(shortNo(input.docNo))})</p>
<p class="center b gap8">เรื่อง<span class="tab"></span>${txt(f.subject)}</p>
${paragraphs(f.paragraphs)}
${detailHtml}
${appointees.length ? `<div class="gap8" style="padding-left:1.27cm">${appointees.map((a: any, i: number) => `<p>${i + 1}. ${txt(a.name)}${a.oldPosition ? ` (${txt(a.oldPosition)})` : ''}${a.newPosition ? ` ให้ดำรงตำแหน่ง ${txt(a.newPosition)}` : ''}</p>`).join('')}</div>` : ''}
${f.conclusion ? `<p class="indent justify gap8">${txt(f.conclusion)}</p>` : ''}
<p class="center">${kind === 'appointment' ? 'สั่ง' : 'ประกาศ'} ณ วันที่ ${esc(date.replace(/ (\d{4})$/, ' พ.ศ.$1'))}</p>
${signBlock(signer, { closing: 'ขอแสดงความนับถือ' })}`;
    return { html: body, page: ORDER_PAGE };
}

function budgetLines(items: unknown) {
    const rows = list(items).filter((r: any) => r && (r.title || r.item || r.source));
    if (!rows.length) return '';
    const total = rows.reduce((s: number, r: any) => s + num(r.amount), 0);
    return `<div class="gap8" style="padding-left:1.27cm">${rows.map((r: any, i: number) =>
        `<div class="row"><div class="value">${i + 1}. ${txt(r.title ?? r.item ?? r.source)}</div><div class="label" style="width:5cm;text-align:right">จำนวน ${money(r.amount)} บาท</div></div>`).join('')}
  <div class="row b"><div class="value">รวมทั้งสิ้น ${money(total)} บาท</div><div class="label" style="width:7cm;text-align:right">(${esc(bahtText(total))})</div></div></div>`;
}

// ─── Budget claim (หนังสือขออนุมัติเบิกเงิน) ──────────────────
function budgetClaim(input: DocInput): Built {
    const f = input.fields;
    const items = list(f.expenses).filter((r: any) => r && r.title);
    const total = items.length ? items.reduce((s: number, r: any) => s + num(r.amount), 0) : num(f.totalAmount);
    const requester: Person = input.requester ?? { name: f.requesterName, position: f.requesterSubDept, signatureUrl: firstImage(f.signature), date: input.issuedAt ?? new Date() };
    const approvals = input.approvals ?? [
        { role: 'ผู้ตรวจ', person: null },
        { role: 'ผู้อนุมัติ', person: null },
    ];
    const body = `${draftMark(input.draft)}
<p class="center b gap16">หนังสือขออนุมัติเบิกเงิน</p>
<p class="gap8">${esc(thiNo(input.docNo))}</p>
${labelRow('เรื่อง', txt(f.subject))}
${labelRow('เรียน', 'นายกสมาคมพัฒนาเยาวชนมุสลิมไทย')}
<div class="row gap8"><div class="label" style="width:3.81cm">สิ่งที่แนบมาด้วย</div><div class="value" style="white-space:nowrap">เอกสารรายละเอียดค่าใช้จ่าย<span style="margin-left:1.27cm">จำนวน 1 ชุด</span></div></div>
<p class="indent justify gap8">ข้าพเจ้า ${txt(requester.name)} ตำแหน่ง ${txt(requester.position ?? '')} ขอเบิกเงินเพื่อ${txt(f.purpose)}${f.projectName ? ` ภายใต้${txt(f.projectName)}` : ''} เป็นจำนวนเงินทั้งสิ้น ${money(total)} บาท (${esc(bahtText(total))}) โดยสามารถตรวจสอบจากเอกสารที่แนบมา</p>
<p class="indent gap16">(ตามรายละเอียดในเอกสารที่แนบมาด้วย)</p>
<p class="gap16" style="margin-left:7.62cm">จึงเรียนมาเพื่อโปรดพิจารณาอนุมัติ</p>
<div style="margin-left:6.6cm;width:7.6cm">${signBlock({ ...requester, date: requester.date ?? input.issuedAt ?? new Date() }, { dotted: true, label: 'ผู้ขออนุมัติ', withDate: true })}</div>
${approvalTable(approvals)}
<div class="page-break"></div>
<p class="center b gap16">เอกสารรายละเอียดค่าใช้จ่าย</p>
<p>กิจกรรม/โครงการ : ${txt(f.projectName)}</p>
<p>วัน/เดือน/ปี ที่ดำเนินการ : ${txt(f.date)}</p>
<p>สถานที่ดำเนินการ : ${txt(f.location)}</p>
<p class="gap16">ช่องทางการโอนเงิน : ${txt(f.accountDetail)}</p>
<p class="gap8">รายละเอียดค่าใช้จ่าย มีดังนี้</p>
<table><tr><th style="width:1.2cm">ที่</th><th>รายการ</th><th style="width:3.6cm">จำนวนเงิน (บาท)</th><th style="width:2.8cm">หมายเหตุ</th></tr>
${items.map((r: any, i: number) => `<tr><td class="c">${i + 1}</td><td>${txt(r.title)}</td><td class="c">${money(r.amount)}</td><td>${txt(r.note ?? '')}</td></tr>`).join('')}
<tr><th colspan="2">รวมเป็นเงินทั้งสิ้น<br><span style="font-weight:400">${esc(bahtText(total))}</span></th><th>${money(total)}</th><th></th></tr></table>
${evidencePage(input.evidence)}`;
    return { html: body, page: FORM_PAGE };
}

// ─── Budget report (รายงานการใช้เงิน) ────────────────────────
function budgetReport(input: DocInput): Built {
    const f = input.fields;
    const spent = list(f.realExpenses).filter((r: any) => r && r.item);
    const sources = list(f.budgetSources).filter((r: any) => r && r.source);
    const spentTotal = spent.reduce((s: number, r: any) => s + num(r.amount), 0);
    const sourceTotal = sources.reduce((s: number, r: any) => s + num(r.amount), 0) || num(f.claimedAmount);
    const remain = sourceTotal - spentTotal;
    const requester: Person = input.requester ?? { name: f.requesterName, position: f.requesterSubDept, signatureUrl: firstImage(f.signature), date: input.issuedAt ?? new Date() };
    const approvals = input.approvals ?? [
        { role: 'ผู้ตรวจสอบเอกสาร การเงินและบัญชี', person: null },
        { role: 'ผู้รับรอง', person: null },
    ];
    const photos = list(f.evidencePhotos).filter((x: any) => typeof x === 'string');
    const body = `${draftMark(input.draft)}
<p class="center b gap16">รายงานการใช้เงิน</p>
<p class="gap8">${esc(thiNo(input.docNo))}</p>
${labelRow('เรื่อง', txt(f.subject))}
${labelRow('เรียน', 'นายกสมาคมพัฒนาเยาวชนมุสลิมไทย (สพยท.)')}
<p class="indent justify gap8">เนื่องด้วย ข้าพเจ้า${txt(requester.name)} ตำแหน่ง ${txt(requester.position ?? '')} ได้ทำการเบิกเงินเพื่อจัด${txt(f.projectName)} จำนวน ${money(f.claimedAmount)} บาท นั้นบัดนี้ข้าพเจ้าได้ดำเนินการเสร็จสิ้นเรียบร้อยแล้ว</p>
<p class="indent gap16">โดยแสดงรายละเอียดตามข้อมูลในเอกสารที่แนบมาด้วย</p>
<p class="gap16" style="margin-left:7.62cm">จึงเรียนมาเพื่อโปรดรับรองรายงาน</p>
<div style="margin-left:6.6cm;width:7.6cm">${signBlock(requester, { dotted: true, label: 'ผู้รายงาน', withDate: true })}</div>
${approvalTable(approvals)}
<div class="page-break"></div>
<p class="center b gap8">รายละเอียดการใช้จ่ายเงิน (ตามจริง)</p>
<table><tr><th style="width:1.2cm">ที่</th><th>รายการ</th><th style="width:3.6cm">จำนวนเงิน (บาท)</th><th style="width:3cm">หลักฐาน (รูปที่)</th></tr>
${spent.map((r: any, i: number) => `<tr><td class="c">${i + 1}</td><td>${txt(r.item)}</td><td class="c">${money(r.amount)}</td><td class="c">${txt(r.evidenceRef)}</td></tr>`).join('')}
<tr><th colspan="2">รวมเป็นเงินทั้งสิ้น<br><span style="font-weight:400">${esc(bahtText(spentTotal))}</span></th><th>${money(spentTotal)}</th><th></th></tr>
<tr><th colspan="2">${remain >= 0 ? 'คงเหลือคืนสมาคมฯ ทั้งสิ้น' : 'ใช้เกินงบประมาณ'}<br><span style="font-weight:400">${esc(bahtText(Math.abs(remain)))}</span></th><th>${money(Math.abs(remain))}</th><th></th></tr></table>
<p class="center b gap8" style="margin-top:20pt">แหล่งที่มาของงบประมาณ (ตามจริง)</p>
<table><tr><th style="width:1.2cm">ที่</th><th>รายการ</th><th style="width:3.6cm">จำนวนเงิน (บาท)</th></tr>
${sources.map((r: any, i: number) => `<tr><td class="c">${i + 1}</td><td>${txt(r.source)}</td><td class="c">${money(r.amount)}</td></tr>`).join('')}
<tr><th colspan="2">รวมเป็นเงินทั้งสิ้น ${esc(bahtText(sourceTotal))}</th><th>${money(sourceTotal)}</th></tr></table>
${photos.map((p, i) => `<div class="page-break"></div><div class="evidence-full"><p class="center b">หลักฐานการใช้จ่าย · รูปที่ ${i + 1}${photos.length > 1 ? ` / ${photos.length}` : ''}</p><img src="${esc(p)}" alt="รูปที่ ${i + 1}"></div>`).join('')}
${evidencePage(input.evidence)}`;
    return { html: body, page: FORM_PAGE };
}

// ─── Project (ใบโครงการ) ─────────────────────────────────────
/** กำหนดการ — days of { date, rows: [{ start, end, activity, speaker, note }] } (or the earlier flat rows). */
const TH_WEEKDAYS = ['วันอาทิตย์', 'วันจันทร์', 'วันอังคาร', 'วันพุธ', 'วันพฤหัสบดี', 'วันศุกร์', 'วันเสาร์'];
function scheduleDays(v: unknown): { date: string; rows: { time: string; activity: string; speaker: string; note: string }[] }[] {
    const filled = (r: any) => [r?.activity, r?.speaker, r?.note].some(x => String(x ?? '').trim());
    const t = (x: unknown) => String(x ?? '').replace(':', '.');
    const days = list(v);
    if (days.length && days.every((d: any) => d && Array.isArray(d.rows))) {
        return days.map((d: any) => ({
            date: typeof d.date === 'string' ? d.date : '',
            rows: d.rows.filter(filled).map((r: any) => ({ time: r.start && r.end ? `${t(r.start)} – ${t(r.end)} น.` : '', activity: r.activity ?? '', speaker: r.speaker ?? '', note: r.note ?? '' })),
        })).filter(d => d.rows.length);
    }
    const rows = days.filter(filled).map((r: any) => ({ time: String(r.time ?? ''), activity: r.activity ?? '', speaker: r.speaker ?? '', note: r.note ?? '' }));
    return rows.length ? [{ date: '', rows }] : [];
}
function dayTitle(no: number, iso: string, many: boolean) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    const date = m ? `${TH_WEEKDAYS[new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay()]}ที่ ${thaiDate(iso)}` : '';
    if (!many) return date;
    return `วันที่ ${no}${date ? ` · ${date}` : ''}`;
}
/** Its own page at the end of a project document; nothing when no row is filled. */
function schedulePage(value: unknown, projectName: unknown) {
    const days = scheduleDays(value);
    if (!days.length) return '';
    const table = (rows: ReturnType<typeof scheduleDays>[number]['rows']) => `<table style="table-layout:fixed"><colgroup><col style="width:22%"><col><col style="width:23%"><col style="width:17%"></colgroup>
<tr><th>เวลา</th><th>กิจกรรม</th><th>วิทยากร</th><th>หมายเหตุ</th></tr>
${rows.map(r => `<tr><td class="c">${txt(r.time)}</td><td>${txt(r.activity)}</td><td>${txt(r.speaker)}</td><td>${txt(r.note)}</td></tr>`).join('')}
</table>`;
    return `<div class="page-break"></div>
<p class="center b">กำหนดการ</p>
${String(projectName ?? '').trim() ? `<p class="center b gap8">${txt(projectName)}</p>` : '<div class="gap8"></div>'}
${days.map((d, i) => {
        const title = dayTitle(i + 1, d.date, days.length > 1);
        return `<div class="${i < days.length - 1 ? 'gap16' : ''}">${title ? `<p class="b gap8">${esc(title)}</p>` : ''}${table(d.rows)}</div>`;
    }).join('')}`;
}

function project(input: DocInput): Built {
    const f = input.fields;
    const advisors = strs(f.advisorNames);
    const objectives = strs(f.objectives);
    const plan = list(f.plan).filter((p: any) => p && p.activity);
    const used = Array.from(new Set(plan.flatMap((p: any) => (Array.isArray(p.months) ? p.months : []).map(Number)))).filter(m => m >= 1 && m <= 12).sort((a, b) => a - b);
    const months = used.length ? Array.from({ length: used[used.length - 1] - used[0] + 1 }, (_, i) => used[0] + i) : [];
    const targets = list(f.targetGroups).filter((t: any) => t && t.title);
    const sources = list(f.budgetSources).filter((t: any) => t && t.title);
    const items = list(f.budgetItems).filter((t: any) => t && t.title);
    const sum = (rows: any[]) => rows.reduce((s, r) => s + num(r.amount), 0);
    const leader: Person = input.requester ?? { name: f.leaderName, position: 'ผู้รับผิดชอบโครงการ' };
    const approvals = input.approvals ?? [{ role: 'ผู้รับผิดชอบโครงการ', person: leader }, { role: 'ผู้อนุมัติโครงการ', person: null }];
    const info = (label: string, value: string) => `<div class="row"><div class="label b" style="width:3.81cm">${esc(label)}</div><div class="value">${value}</div></div>`;
    const moneyRows = (rows: any[], n: string) => rows.map((r: any, i: number) =>
        `<div class="row" style="padding-left:2.54cm"><div class="value">${n}.${i + 1} ${txt(r.title)}</div><div class="label" style="width:4.5cm;text-align:right">${num(r.amount) ? `จำนวน ${money(r.amount)} บาท` : ''}</div></div>`).join('');
    const totalRow = (rows: any[]) => sum(rows) ? `<div class="row b" style="padding-left:2.54cm"><div class="value">รวมงบประมาณทั้งสิ้นเป็นเงิน ${money(sum(rows))} บาท</div><div class="label" style="width:6.5cm;text-align:right">(${esc(bahtText(sum(rows)))})</div></div>` : '';

    const body = `${draftMark(input.draft)}
${input.docNo ? `<p class="gap8">${esc(input.docNo)}</p>` : ''}
${info('ชื่อโครงการ', txt(f.projectName))}
${info('หน่วยงาน', txt([f.departmentOrg, f.departmentSub].filter(Boolean).join(' ')))}
${info('ผู้รับผิดชอบ', txt(f.leaderName))}
${info('ที่ปรึกษาโครงการ', advisors.map((a, i) => `${advisors.length > 1 ? `${i + 1}. ` : ''}${txt(a)}`).join('<br>') || '-')}
${info('ระยะเวลาดำเนินงาน', txt(f.period))}
<hr style="border:0;border-top:1.5px solid #000;margin:6pt 0 8pt">
<p class="b">1. หลักการและเหตุผล</p>
${paragraphs(String(f.reason ?? '').split(/\n\s*\n|\n/))}
<p class="b">2. วัตถุประสงค์</p>
<div class="gap8">${objectives.map((o, i) => `<p style="padding-left:1.27cm">2.${i + 1} ${txt(o)}</p>`).join('')}</div>
<p class="b gap8">3. แผนการดำเนินงาน/ขั้นตอนการดำเนินงาน</p>
${plan.length ? `<table class="gap8"><tr><th rowspan="2" style="width:1cm">ที่</th><th rowspan="2">กิจกรรม</th>${months.length ? `<th colspan="${months.length}">ระยะเวลา (เดือน)</th>` : '<th rowspan="2">ระยะเวลา</th>'}</tr>
<tr>${months.map(m => `<th style="width:1.3cm">${TH_MONTHS_SHORT[m - 1]}</th>`).join('')}</tr>
${plan.map((p: any, i: number) => {
        const set = new Set((p.months ?? []).map(Number));
        return `<tr><td class="c">${i + 1}</td><td>${txt(p.activity)}</td>${months.length ? months.map(m => `<td class="c">${set.has(m) ? '✓' : ''}</td>`).join('') : '<td></td>'}</tr>`;
    }).join('')}</table>` : '<p class="gap8" style="padding-left:1.27cm">-</p>'}
<p class="b">4. สถานที่และระยะเวลาการดำเนินงาน</p>
<div class="gap8"><p style="padding-left:1.27cm"><b>4.1 สถานที่การดำเนินงาน</b><span class="tab"></span>${txt(f.location)}</p>
<p style="padding-left:1.27cm"><b>4.2 ระยะเวลาการดำเนินงาน</b><span class="tab"></span>${txt(f.period)}</p></div>
${targets.length ? `<p class="b">5. กลุ่มเป้าหมาย</p><div class="gap8">${targets.map((t: any, i: number) => `<p style="padding-left:1.27cm">5.${i + 1} ${txt(t.title)}${t.amount ? ` จำนวน ${esc(t.amount)} ${esc(String(t.unit ?? '').trim() || 'คน')}` : ''}</p>`).join('')}</div>` : ''}
<p class="b">${targets.length ? 6 : 5}. แหล่งที่มาของงบประมาณและงบประมาณที่ใช้ในกิจกรรม</p>
<p class="b" style="padding-left:1.27cm">${targets.length ? 6 : 5}.1 แหล่งที่มาของงบประมาณ</p>
${moneyRows(sources, `${targets.length ? 6 : 5}.1`)}${totalRow(sources)}
<p class="b" style="padding-left:1.27cm;margin-top:4pt">${targets.length ? 6 : 5}.2 งบประมาณที่ใช้ในกิจกรรม</p>
${moneyRows(items, `${targets.length ? 6 : 5}.2`)}${totalRow(items)}
<p class="b" style="margin-top:8pt">${targets.length ? 7 : 6}. การประเมินผล</p>
${numberedList(f.evaluation, targets.length ? 7 : 6)}
<p class="b">${targets.length ? 8 : 7}. ผลที่คาดว่าจะได้รับ</p>
${numberedList(f.expectedResult, targets.length ? 8 : 7)}
<p class="b gap8">${targets.length ? 9 : 8}. การอนุมัติโครงการ</p>
${approvalTable(approvals)}
${schedulePage(f.schedule, f.projectName)}`;
    return { html: body, page: { ...LETTER_PAGE, pageNumbers: true } };
}

// ─── Project report (แบบรายงานสรุปการดำเนินงานโครงการ) ─────────
const PROCESS = ['การประชุม วางแผนในการดำเนินกิจกรรม', 'การดำเนินกิจกรรมที่เป็นไปตามกำหนดขั้นตอน', 'การนิเทศติดตามกำกับการดำเนินกิจกรรมตามขั้นตอนที่กำหนด', 'การประเมินผลการดำเนินกิจกรรม', 'การวิเคราะห์และนำผลประเมินไปใช้ในการพัฒนาอย่างต่อเนื่อง'];
const RESOURCE = ['ความร่วมมือ/ความมุ่งมั่นของผู้ร่วมงาน', 'งบประมาณเหมาะสม', 'วัสดุอุปกรณ์ อาคารสถานที่ ที่ใช้ปฏิบัติงานเหมาะสม', 'การบริหารจัดการโครงการเหมาะสม', 'สารสนเทศในการวางแผน ดำเนินการ และประเมินโครงการ', 'สภาพแวดล้อมที่เอื้อในการปฏิบัติงานโครงการ'];

function scoreTable(labels: string[], scores: Record<string, unknown> | undefined, prefix: string) {
    const vals = labels.map((_, i) => num(scores?.[`${prefix}${i + 1}`]));
    const given = vals.filter(v => v > 0);
    const total = given.reduce((s, v) => s + v, 0);
    return `<table class="gap8"><tr><th rowspan="2">รายการ</th><th colspan="5">ผลการประเมิน</th></tr>
<tr><th style="width:1.6cm">ดีมาก (5)</th><th style="width:1.4cm">ดี (4)</th><th style="width:1.6cm">พอใช้ (3)</th><th style="width:1.8cm">ปรับปรุง (2)</th><th style="width:2.2cm">ปรับปรุงด่วน (1)</th></tr>
${labels.map((l, i) => `<tr><td>${i + 1}. ${esc(l)}</td>${[5, 4, 3, 2, 1].map(s => `<td class="c">${vals[i] === s ? '✓' : ''}</td>`).join('')}</tr>`).join('')}
<tr><th>รวม / เฉลี่ย</th><th colspan="5">${total} / ${given.length ? (total / given.length).toFixed(2) : '-'}</th></tr></table>`;
}

function finalReport(input: DocInput): Built {
    const f = input.fields;
    const items = list(f.budgetSummary).filter((r: any) => r && r.title);
    const total = items.reduce((s: number, r: any) => s + num(r.amount), 0);
    const photos = list(f.photos).filter((x: any) => typeof x === 'string');
    const reporter: Person = input.requester ?? { name: f.reporterName, position: 'ผู้รายงาน', signatureUrl: firstImage(f.signature) };
    const info = (n: string, label: string, value: string) => `<div class="row"><div class="label b" style="width:5.5cm">${n}. ${esc(label)}</div><div class="value">${value}</div></div>`;
    const numbered = (n: string, items: unknown) => strs(items).map((x, i) => `<p style="padding-left:1.27cm">${n}.${i + 1} ${txt(x)}</p>`).join('') || '<p style="padding-left:1.27cm">-</p>';
    const body = `${draftMark(input.draft)}
<p class="center b">แบบรายงานสรุปการดำเนินงานโครงการ/กิจกรรม</p>
${input.docNo ? `<p class="center">${esc(input.docNo)}</p>` : ''}
<p class="center gap16">สังกัด${txt(f.departmentSub || f.departmentOrg)}</p>
${info('1', 'ชื่อโครงการ', txt(f.projectName))}
${info('2', 'ผู้รับผิดชอบโครงการ', txt(f.leaderName))}
${info('3', 'สังกัดที่รับผิดชอบ', txt([f.departmentOrg, f.departmentSub].filter(Boolean).join(' ')))}
${info('4', 'วัน/เดือน/ปี ที่จัดโครงการ', txt(f.projectDate))}
<p class="b">5. วัตถุประสงค์โครงการ</p><div class="gap8">${numbered('5', f.objectives)}</div>
<p class="b">6. การประเมินผลกิจกรรม</p>
<p class="b" style="padding-left:1.27cm">6.1 การประเมินผลด้านกระบวนการ (Process Evaluation)</p>
${scoreTable(PROCESS, f.evalProcess, 'p')}
<p class="b" style="padding-left:1.27cm">6.2 ประเมินผลการจัดหาทรัพยากร (ปัจจัย)</p>
${scoreTable(RESOURCE, f.evalResource, 'r')}
<p class="b">7. จุดเด่นของโครงการ/ข้อดี</p><div class="gap8">${numbered('7', f.highlights)}</div>
<p class="b">8. ปัญหาและอุปสรรค</p><div class="gap8">${numbered('8', f.obstacles)}</div>
<p class="b">9. ข้อเสนอแนะหรือข้อแก้ไข</p><div class="gap8">${numbered('9', f.suggestions)}</div>
<p class="b gap8">10. สรุปค่าใช้จ่ายทั้งหมด</p>
<table class="gap16"><tr><th style="width:1.2cm">ที่</th><th>รายการ</th><th style="width:3.6cm">จำนวนเงิน (บาท)</th></tr>
${items.map((r: any, i: number) => `<tr><td class="c">${i + 1}</td><td>${txt(r.title)}</td><td class="c">${money(r.amount)}</td></tr>`).join('')}
<tr><th colspan="2">รวมเป็นเงินทั้งสิ้น ${esc(bahtText(total))}</th><th>${money(total)}</th></tr></table>
<div style="margin-left:6.6cm;width:7.6cm">${signBlock(reporter, { dotted: true, label: 'ผู้รายงาน' })}</div>
${photos.length ? `<div class="page-break"></div><p class="center b gap8">ภาพกิจกรรม</p><div class="photos">${photos.map(p => `<img src="${esc(p)}" alt="">`).join('')}</div>` : ''}`;
    return { html: body, page: { ...FORM_PAGE, margins: [4.3, 2.54, 2.54, 2.54] } };
}

// ─── Small project (ใบโครงการขนาดเล็ก) — one or two pages ─────
function smallProject(input: DocInput): Built {
    const f = input.fields;
    const items = list(f.budgetItems).filter((t: any) => t && t.title);
    const total = items.reduce((s: number, r: any) => s + num(r.amount), 0);
    const leader: Person = input.requester ?? { name: f.leaderName, position: 'ผู้รับผิดชอบโครงการ' };
    const approvals = input.approvals ?? [{ role: 'ผู้รับผิดชอบโครงการ', person: leader }, { role: 'ผู้อนุมัติโครงการ', person: null }];
    const info = (label: string, value: string) => `<div class="row"><div class="label b" style="width:3.81cm">${esc(label)}</div><div class="value">${value}</div></div>`;
    const body = `${draftMark(input.draft)}
${input.docNo ? `<p class="gap8">${esc(input.docNo)}</p>` : ''}
<p class="center b gap8">ใบโครงการขนาดเล็ก</p>
${info('ชื่อโครงการ', txt(f.projectName))}
${info('หน่วยงาน', txt([f.departmentOrg, f.departmentSub].filter(Boolean).join(' ')))}
${info('ผู้รับผิดชอบ', txt(f.leaderName))}
${info('วันที่ดำเนินการ', txt(f.period))}
${info('สถานที่', txt(f.location))}
${info('ผู้เข้าร่วม', txt(f.participants))}
<hr style="border:0;border-top:1.5px solid #000;margin:6pt 0 8pt">
<p class="b">1. วัตถุประสงค์</p>
<div class="gap8">${strs(f.objectives).map((o, i) => `<p style="padding-left:1.27cm">1.${i + 1} ${txt(o)}</p>`).join('') || '<p style="padding-left:1.27cm">-</p>'}</div>
<p class="b">2. กิจกรรม</p>
<div class="gap8">${strs(f.activities).map((o, i) => `<p style="padding-left:1.27cm">2.${i + 1} ${txt(o)}</p>`).join('') || '<p style="padding-left:1.27cm">-</p>'}</div>
<p class="b gap8">3. งบประมาณ</p>
${items.length ? `<table class="gap8"><tr><th style="width:1.2cm">ที่</th><th>รายการ</th><th style="width:3.6cm">จำนวนเงิน (บาท)</th></tr>
${items.map((r: any, i: number) => `<tr><td class="c">${i + 1}</td><td>${txt(r.title)}</td><td class="c">${money(r.amount)}</td></tr>`).join('')}
<tr><th colspan="2">รวมเป็นเงินทั้งสิ้น ${esc(bahtText(total))}</th><th>${money(total)}</th></tr></table>` : '<p class="gap8" style="padding-left:1.27cm">ไม่ใช้งบประมาณ</p>'}
<p class="b">4. ผลที่คาดว่าจะได้รับ</p>
${numberedList(f.expectedResult, 4)}
<p class="b gap8">5. การอนุมัติโครงการ</p>
${approvalTable(approvals)}
${schedulePage(f.schedule, f.projectName)}`;
    return { html: body, page: { ...LETTER_PAGE, pageNumbers: true } };
}

// ─── Entry point ──────────────────────────────────────────────
export function buildDocument(input: DocInput): Built {
    switch (typeId(input.type)) {
        case 'budget_claim': return budgetClaim(input);
        case 'budget_report': return budgetReport(input);
        case 'project_doc': return project(input);
        case 'small_project': return smallProject(input);
        case 'final_report': return finalReport(input);
        case 'announcement': return announcement(input, 'announcement');
        case 'appointment': return announcement(input, 'appointment');
        default: return letter(input);
    }
}
