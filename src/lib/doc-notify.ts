// Who to notify about document requests and media posts (see lib/notify.ts for delivery).
import { prisma } from './prisma';
import { documentTitle, sameDept, SIGNER_FLOW } from './docflow';
import { mayActOnStep } from './docflow-config';
import { typeId } from './pdf/templates';
import { thaiYearNow } from './pdf/thai';
import { notify, staffWith } from './notify';

const short = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** People who may act on the request's pending step(s) — the same rule as the approvals inbox. */
export async function pendingActors(requestId: string): Promise<string[]> {
    const r = await prisma.documentRequest.findUnique({ where: { id: requestId }, include: { steps: { where: { status: 'pending' } } } });
    if (!r || !r.steps.length) return [];
    const type = typeId(r.requestType);
    const out = new Set<string>();
    const open = r.steps.filter(s => !s.assigneeId);
    r.steps.forEach(s => { if (s.assigneeId) out.add(s.assigneeId); });
    if (open.length) {
        // everyone placed in that year, plus the super admin(s)
        const people = await prisma.user.findMany({
            where: { OR: [{ role: 'SUPER_ADMIN' }, { years: { some: { thaiYear: r.thaiYear, access: 'edit' } } }] },
            select: { id: true, role: true, permissions: true },
        });
        for (const s of open) {
            for (const u of people) {
                if (out.has(u.id)) continue;
                const ok = await mayActOnStep({ userId: u.id, isSuper: u.role === 'SUPER_ADMIN', permissions: u.permissions }, { type, year: r.thaiYear, department: r.department }, s.role, sameDept);
                if (ok) out.add(u.id);
            }
        }
    }
    return [...out];
}

async function requestInfo(requestId: string) {
    const r = await prisma.documentRequest.findUnique({ where: { id: requestId }, select: { id: true, requestType: true, requestedBy: true, requestedById: true, fields: true, resultDoc: { select: { docNo: true } } } });
    if (!r) return null;
    const type = typeId(r.requestType);
    return { ...r, type, title: short(documentTitle((r.fields ?? {}) as Record<string, any>, type) || r.requestType) };
}

/** The pending step changed: tell whoever must approve / sign now. */
export async function notifyPending(requestId: string, actorId?: string) {
    try {
        const info = await requestInfo(requestId);
        if (!info) return;
        const sign = SIGNER_FLOW.has(info.type);
        await notify(await pendingActors(requestId), 'doc_action', {
            title: sign ? 'มีเอกสารรอคุณลงนาม' : 'มีเอกสารรอคุณพิจารณา',
            body: `${info.requestType}: ${info.title} — จาก ${info.requestedBy}`,
            url: '/approvals', tag: `req-${requestId}`,
        }, { except: actorId });
    } catch (e) { console.error('[notify] pending', e); }
}

/** Sent back for changes (by an approver, or a revision of an issued document). */
export async function notifyReturned(requestId: string, note: string, byName: string | null | undefined, actorId?: string, revision = false) {
    try {
        const info = await requestInfo(requestId);
        if (!info) return;
        await notify([info.requestedById], 'doc_returned', {
            title: revision ? 'มีการขอแก้ไขเอกสารของคุณ' : 'คำขอเอกสารถูกส่งกลับแก้ไข',
            body: `${info.title}${byName ? ` — ${byName}` : ''}: ${short(note, 140)}`,
            url: '/documents?tab=pending', tag: `req-${requestId}`,
        }, { except: actorId });
    } catch (e) { console.error('[notify] returned', e); }
}

/** Approved by every step / signed — the document has its number. */
export async function notifyIssued(requestId: string, actorId?: string) {
    try {
        const info = await requestInfo(requestId);
        if (!info) return;
        await notify([info.requestedById], 'doc_issued', {
            title: 'เอกสารของคุณออกเลขแล้ว',
            body: `${info.title}${info.resultDoc?.docNo ? ` · ${info.resultDoc.docNo}` : ''}`,
            url: '/documents?tab=pending', tag: `req-${requestId}`,
        }, { except: actorId });
    } catch (e) { console.error('[notify] issued', e); }
}

/** A request of a type the secretary issues directly (no approval chain, no signer) was sent in. */
export async function notifyDocNewDirect(requestId: string, actorId?: string) {
    try {
        const r = await prisma.documentRequest.findUnique({ where: { id: requestId }, select: { thaiYear: true } });
        const info = await requestInfo(requestId);
        if (!r || !info) return;
        await notify(await staffWith('documents.edit', r.thaiYear), 'doc_new_direct', {
            title: 'มีคำขอเอกสารใหม่รอออกเลข',
            body: `${info.requestType}: ${info.title} — จาก ${info.requestedBy}`,
            url: '/documents?tab=pending', tag: `req-${requestId}`,
        }, { except: actorId });
    } catch (e) { console.error('[notify] new direct', e); }
}

// ─── Media posts ─────────────────────────────────────────────
export async function notifyMediaPending(postId: string, actorId?: string) {
    try {
        const p = await prisma.mediaPost.findUnique({ where: { id: postId }, select: { title: true, department: true, publishAt: true } });
        if (!p) return;
        const when = p.publishAt.toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        await notify(await staffWith('media.review', thaiYearNow()), 'media_pending', {
            title: 'มีงานสื่อรอตรวจ', body: `${short(p.title)} — ${p.department} · ลง ${when}`, url: '/media-review', tag: `media-${postId}`,
        }, { except: actorId });
    } catch (e) { console.error('[notify] media pending', e); }
}

export async function notifyMediaResult(postId: string, approved: boolean, actorId?: string) {
    try {
        const p = await prisma.mediaPost.findUnique({ where: { id: postId }, select: { title: true, note: true, requestedById: true } });
        if (!p) return;
        await notify([p.requestedById], 'media_result', {
            title: approved ? 'งานสื่อของคุณผ่านการตรวจแล้ว' : 'งานสื่อของคุณถูกส่งกลับแก้ไข',
            body: `${short(p.title)}${p.note ? `: ${short(p.note, 140)}` : ''}`, url: '/media-review', tag: `media-${postId}`,
        }, { except: actorId });
    } catch (e) { console.error('[notify] media result', e); }
}
