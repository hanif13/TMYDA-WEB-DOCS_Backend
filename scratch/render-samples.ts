// Dev check: render the latest request of each type to PDF (scratchpad). Not part of the app.
import 'dotenv/config';
import fs from 'fs';
import { prisma } from '../src/lib/prisma';
import { buildDocument } from '../src/lib/pdf/templates';
import { renderPdf } from '../src/lib/pdf/render';

const OUT = process.argv[2];
(async () => {
    const types = await prisma.documentRequest.findMany({ distinct: ['requestType'], select: { requestType: true } });
    for (const { requestType } of types) {
        const r = await prisma.documentRequest.findFirst({ where: { requestType, NOT: { fields: { equals: {} } } }, orderBy: { createdAt: 'desc' } });
        if (!r) continue;
        const built = buildDocument({ type: requestType, fields: r.fields as any, draft: true });
        const t = Date.now();
        const pdf = await renderPdf(built.html, built.page);
        const name = `${OUT}/${requestType.replace(/[\/ ]/g, '_')}.pdf`;
        fs.writeFileSync(name, pdf);
        console.log(requestType, pdf.length, `${Date.now() - t}ms`);
    }
    await prisma.$disconnect();
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
