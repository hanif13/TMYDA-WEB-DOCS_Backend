// ─── Granular Permissions Configuration ──────────────────────
// Central source of truth for all permissions in the system

export interface PermissionItem {
    key: string;
    label: string;
    type: 'view' | 'edit';
}

export interface PermissionGroup {
    groupLabel: string;
    permissions: PermissionItem[];
}

// ═══ Permissions Catalog ═══
export const PERMISSION_CATALOG: PermissionGroup[] = [
    {
        groupLabel: 'หลัก',
        permissions: [
            { key: 'dashboard.view', label: 'Dashboard — ดู', type: 'view' },
            { key: 'completed_projects.view', label: 'โครงการที่เสร็จสิ้น — ดู', type: 'view' },
            { key: 'committee.view', label: 'คณะกรรมการ — ดู', type: 'view' },
            { key: 'committee.edit', label: 'คณะกรรมการ — แก้ไข', type: 'edit' },
            { key: 'transliteration.view', label: 'คำทับศัพท์ — ดู', type: 'view' },
            { key: 'calendar.view', label: 'ปฏิทินกิจกรรม — ดู', type: 'view' },
            { key: 'calendar.edit', label: 'ปฏิทินกิจกรรม — เพิ่ม/แก้ไขกิจกรรม', type: 'edit' },
        ],
    },
    {
        groupLabel: 'กลุ่มงานเลขานุการ',
        permissions: [
            { key: 'documents.view', label: 'เอกสาร — ดู/ขอเอกสาร', type: 'view' },
            { key: 'documents.edit', label: 'เอกสาร — จัดการ (เพิ่ม/ลบ/แก้ไข)', type: 'edit' },
            { key: 'registry.view', label: 'ทะเบียนเอกสาร — ดู', type: 'view' },
            { key: 'registry.edit', label: 'ทะเบียนเอกสาร — แก้ไข', type: 'edit' },
            { key: 'annual_projects.view', label: 'โครงการประจำปี — ดู', type: 'view' },
            { key: 'annual_projects.edit', label: 'โครงการประจำปี — แก้ไข', type: 'edit' },
            { key: 'projects.view', label: 'จัดการโครงการ — ดู', type: 'view' },
            { key: 'projects.edit', label: 'จัดการโครงการ — แก้ไข', type: 'edit' },
        ],
    },
    {
        groupLabel: 'การลงนามและอนุมัติเอกสาร',
        permissions: [
            { key: 'documents.sign', label: 'ลงนามเอกสาร — ถูกเลือกเป็นผู้ลงนามหนังสือ/ประกาศ/คำสั่งได้', type: 'edit' },
            { key: 'approve.unit_head', label: 'อนุมัติขั้นหัวหน้าหน่วย (เฉพาะเอกสารของหน่วยงานตนเอง)', type: 'edit' },
            { key: 'approve.secretary', label: 'ตรวจขั้นเลขาสำนักอำนวยการ', type: 'edit' },
            { key: 'approve.finance', label: 'ตรวจขั้นการเงินสำนักอำนวยการ / แนบสลิปโอนเงิน', type: 'edit' },
            { key: 'approve.office_director', label: 'อนุมัติขั้นผู้อำนวยการสำนักอำนวยการ', type: 'edit' },
            { key: 'approve.director', label: 'อนุมัติขั้นผู้อำนวยการกลุ่มฟิตยะตุลฮัก', type: 'edit' },
        ],
    },
    {
        groupLabel: 'งานสื่อประชาสัมพันธ์',
        permissions: [
            { key: 'media.submit', label: 'ส่งตรวจงานสื่อประชาสัมพันธ์', type: 'edit' },
            { key: 'media.review', label: 'ตรวจ/อนุมัติงานสื่อ และจัดตารางการลงสื่อ', type: 'edit' },
        ],
    },
    {
        groupLabel: 'กลุ่มงานการเงินและบัญชี',
        permissions: [
            { key: 'income_expense.view', label: 'รายรับ-รายจ่าย — ดู', type: 'view' },
            { key: 'income_expense.edit', label: 'รายรับ-รายจ่าย — แก้ไข', type: 'edit' },
        ],
    },
    {
        groupLabel: 'กลุ่มงานสมาชิก',
        permissions: [
            { key: 'members.view', label: 'ข้อมูลสมาชิก — ดู', type: 'view' },
            { key: 'members.edit', label: 'ข้อมูลสมาชิก — จัดการ', type: 'edit' },
        ],
    },
    {
        groupLabel: 'จัดการเว็บไซต์หลัก',
        permissions: [
            { key: 'website.view', label: 'เว็บไซต์หลัก — ดู', type: 'view' },
            { key: 'website.edit', label: 'เว็บไซต์หลัก — จัดการ (ข่าว/ประกาศ/แบนเนอร์/หน้าแรก)', type: 'edit' },
            { key: 'site_members.view', label: 'สมาชิกเว็บไซต์ — ดูใบสมัครและข้อมูลส่วนบุคคล', type: 'view' },
            { key: 'site_members.edit', label: 'สมาชิกเว็บไซต์ — อนุมัติ/ไม่อนุมัติ/ระงับ', type: 'edit' },
        ],
    },
    {
        groupLabel: 'ระบบ',
        permissions: [
            { key: 'users.view', label: 'ผู้ใช้งาน — ดูรายชื่อ (การเพิ่ม/แก้ไขผู้ใช้และสิทธิ์ทำได้เฉพาะผู้ดูแลระบบ)', type: 'view' },
            { key: 'settings.view', label: 'ตั้งค่า — ดู', type: 'view' },
            { key: 'settings.edit', label: 'ตั้งค่า — แก้ไข', type: 'edit' },
            { key: 'activity_logs.view', label: 'ประวัติการใช้งาน — ดู', type: 'view' },
        ],
    },
];

// ═══ All permission keys (flat list) ═══
export const ALL_PERMISSION_KEYS: string[] = PERMISSION_CATALOG.flatMap(g => g.permissions.map(p => p.key));

// ═══ Roles ═══
// Two roles only. SUPER_ADMIN manages the whole system (users, permissions, years, structure,
// approval set-up). USER can do exactly what the super admin ticked for them, per working year.
// Older role values (ADMIN, FINANCE, VIEWER) still in the database are read as USER.
export const ROLES = ['SUPER_ADMIN', 'USER'] as const;
export const ROLE_LABELS: Record<string, string> = { SUPER_ADMIN: 'ผู้ดูแลระบบ', USER: 'ผู้ใช้งาน' };
export const normalizeRole = (role: unknown) => (role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'USER');

// ═══ Permission presets ═══
// Quick ways to tick a set of permissions when adding/editing someone; nothing is tied to them.
const BASIC = ['dashboard.view', 'completed_projects.view', 'committee.view', 'transliteration.view', 'calendar.view', 'documents.view', 'registry.view', 'annual_projects.view', 'projects.view'];
export const PERMISSION_PRESETS: Record<string, { label: string; permissions: string[] }> = {
    basic: { label: 'พื้นฐาน — ดูข้อมูลและขอเอกสาร', permissions: BASIC },
    staff: {
        label: 'เจ้าหน้าที่ — งานเอกสาร โครงการ กรรมการ สมาชิก เว็บไซต์',
        permissions: [...BASIC, 'committee.edit', 'calendar.edit', 'documents.edit', 'registry.edit', 'annual_projects.edit', 'projects.edit', 'income_expense.view', 'members.view', 'members.edit', 'website.view', 'website.edit', 'site_members.view', 'site_members.edit'],
    },
    finance: { label: 'การเงิน — รายรับ-รายจ่าย และขั้นการเงิน', permissions: [...BASIC, 'income_expense.view', 'income_expense.edit', 'approve.finance'] },
    media: { label: 'สื่อประชาสัมพันธ์ — ส่งและตรวจงานสื่อ', permissions: [...BASIC, 'media.submit', 'media.review'] },
    website: { label: 'เว็บไซต์ — ข่าว ประกาศ และสมาชิกเว็บไซต์', permissions: [...BASIC, 'website.view', 'website.edit', 'site_members.view', 'site_members.edit'] },
};

/** Permissions of the old roles (only to read old data / old CSV files). */
const LEGACY_ROLE_PERMISSIONS: Record<string, string[]> = {
    ADMIN: PERMISSION_PRESETS.staff.permissions.filter(p => p !== 'calendar.edit'),
    FINANCE: PERMISSION_PRESETS.finance.permissions.filter(p => p !== 'approve.finance'),
    VIEWER: BASIC,
};
/** Kept for older callers: SUPER_ADMIN → everything; anything else → the old role's set or "พื้นฐาน". */
export const ROLE_PRESETS: Record<string, string[]> = { SUPER_ADMIN: [...ALL_PERMISSION_KEYS], USER: BASIC, ...LEGACY_ROLE_PERMISSIONS };

// ═══ Helper Functions ═══
export function getDefaultPermissions(role: string): string[] {
    return ROLE_PRESETS[role] || BASIC;
}

export function hasPermission(userPermissions: string[], permission: string): boolean {
    // SUPER_ADMIN check: if permissions include 'all' (legacy) or all keys
    if (userPermissions.includes('all')) return true;
    return userPermissions.includes(permission);
}
