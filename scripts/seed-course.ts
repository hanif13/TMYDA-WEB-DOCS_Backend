// Upsert a course from a JSON file into the DB in DATABASE_URL. Course data is members-only:
// keep the JSON outside this public repo (e.g. ../migration/course-data/).
// Usage: npx ts-node scripts/seed-course.ts ../migration/course-data/course-stand-up.json
import fs from 'fs';
import { prisma } from '../src/lib/prisma';
import { CONTENT_TYPES, clean } from '../src/lib/site-schema';

async function main() {
    const file = process.argv[2];
    if (!file) throw new Error('usage: seed-course.ts <file.json>');
    const src = JSON.parse(fs.readFileSync(file, 'utf8'));
    const db = (process.env.DATABASE_URL ?? '').split('/').pop()?.split('?')[0];
    console.log(`target database: ${db}`);
    const data = clean(CONTENT_TYPES.course.data, src.data);
    const existing = await prisma.siteContent.findUnique({ where: { type_slug: { type: 'course', slug: src.slug } } });
    if (existing) {
        await prisma.siteContent.update({ where: { id: existing.id }, data: { title: src.title, data, isPublished: src.isPublished ?? true } });
        console.log(`updated course ${src.slug}`);
    } else {
        const last = await prisma.siteContent.findFirst({ where: { type: 'course' }, orderBy: { order: 'desc' } });
        await prisma.siteContent.create({
            data: { type: 'course', slug: src.slug, title: src.title, data, isPublished: src.isPublished ?? true, order: (last?.order ?? -1) + 1, createdBy: 'seed-course' },
        });
        console.log(`created course ${src.slug}`);
    }
}
main().catch(e => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
