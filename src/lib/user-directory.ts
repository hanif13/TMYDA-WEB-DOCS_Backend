import { prisma } from './prisma';

// Responsible-person fields (project lead, project leader in document requests) accept only the
// name of an account in the system. Old records typed before this rule keep their text until edited.

export type DirectoryEntry = { id: string; name: string; position: string | null; department: string | null; subDepartment: string | null; inYear: boolean };

export async function userDirectory(year: number): Promise<DirectoryEntry[]> {
    const users = await prisma.user.findMany({
        select: {
            id: true, name: true, position: true,
            years: { where: { thaiYear: year }, select: { position: true, subDepartment: true, department: { select: { name: true } } } },
        },
    });
    return users
        .filter(u => u.name.trim())
        .map(u => {
            const y = u.years[0];
            return {
                id: u.id,
                name: u.name.trim(),
                position: y?.position || y?.subDepartment || u.position || null,
                department: y?.department?.name ?? null,
                subDepartment: y?.subDepartment ?? null,
                inYear: !!y,
            };
        })
        // people of that year first, then everyone else
        .sort((a, b) => Number(b.inYear) - Number(a.inYear) || a.name.localeCompare(b.name, 'th'));
}

/** Names from `names` that are not the name of any user (empty strings are ignored). */
export async function unknownUserNames(names: unknown[]): Promise<string[]> {
    const wanted = [...new Set(names.map(n => String(n ?? '').trim()).filter(Boolean))];
    if (!wanted.length) return [];
    const found = await prisma.user.findMany({ select: { name: true } });
    const known = new Set(found.map(u => u.name.trim()));
    return wanted.filter(n => !known.has(n));
}

export const unknownNameMessage = (names: string[]) =>
    `ผู้รับผิดชอบต้องเป็นผู้ใช้งานในระบบ ไม่พบชื่อ: ${names.join(', ')}`;
