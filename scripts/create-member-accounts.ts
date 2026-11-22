// ============================================================
// สร้างบัญชีเข้าเว็บไซต์หลัก (เว็บ 1) ให้สมาชิกในทะเบียน (Member) ที่อนุมัติแล้วและยังไม่มีบัญชี
//   อีเมล  = อีเมลที่สมาชิกกรอกไว้
//   รหัสผ่าน = เบอร์โทรศัพท์ (ตัวเลขล้วน) — ต้องตั้งรหัสใหม่เมื่อเข้าสู่ระบบครั้งแรก
// Idempotent: members that already have an account, or whose email is taken, are skipped.
//
//   npx ts-node --transpile-only scripts/create-member-accounts.ts            # dry run (counts only)
//   npx ts-node --transpile-only scripts/create-member-accounts.ts --apply    # create on the dev DB
// Running against any database other than fityatulhak_dev also needs --production (ask first).
// Prints counts only — never emails, phone numbers or passwords.
// ============================================================
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();
const apply = process.argv.includes('--apply');
const production = process.argv.includes('--production');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

(async () => {
    const db = (process.env.DATABASE_URL || '').split('/').pop()?.split('?')[0];
    if (db !== 'fityatulhak_dev' && !production) throw new Error(`refusing to run on "${db}" without --production`);

    const members = await prisma.member.findMany({ where: { status: 'อนุมัติ', account: null }, orderBy: { createdAt: 'asc' } });
    const taken = new Set((await prisma.siteMember.findMany({ select: { email: true } })).map(a => a.email));
    const plan: { id: string; email: string; phone: string; m: (typeof members)[number] }[] = [];
    const skipped: Record<string, number> = { noEmail: 0, noPhone: 0, emailTaken: 0, duplicateInBatch: 0 };
    for (const m of members) {
        const email = (m.email || '').trim().toLowerCase();
        const phone = (m.phoneNumber || '').replace(/\D/g, '');
        if (!EMAIL_RE.test(email)) { skipped.noEmail++; continue; }
        if (phone.length < 9) { skipped.noPhone++; continue; }
        if (taken.has(email)) { skipped.emailTaken++; continue; }
        if (plan.some(p => p.email === email)) { skipped.duplicateInBatch++; continue; }
        plan.push({ id: m.id, email, phone, m });
    }
    console.log(JSON.stringify({ database: db, approvedWithoutAccount: members.length, toCreate: plan.length, skipped, apply }));
    if (!apply) return;

    const now = new Date();
    let created = 0;
    for (const p of plan) {
        await prisma.siteMember.create({
            data: {
                email: p.email, passwordHash: await bcrypt.hash(p.phone, 10), name: p.m.fullName, phone: p.phone,
                province: p.m.workProvince, birthdate: p.m.birthDate, status: 'approved', emailVerifiedAt: now,
                submittedAt: p.m.createdAt, reviewedAt: now, reviewedBy: 'นำเข้าจากทะเบียนสมาชิก',
                memberId: p.id, mustChangePassword: true, accepted: ['ข้อบังคับองค์กร'],
            },
        });
        created++;
    }
    console.log(JSON.stringify({ created }));
})()
    .catch(e => { console.error('FAILED:', e.message); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
