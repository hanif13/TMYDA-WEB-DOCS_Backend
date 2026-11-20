// Dev check: render one request (by id) as a final document without saving anything.
import 'dotenv/config';
import fs from 'fs';
import { prisma } from '../src/lib/prisma';
import { renderRequest } from '../src/lib/docflow';
(async () => {
    const r = await prisma.documentRequest.findUnique({ where: { id: process.argv[2] } });
    if (!r) throw new Error('not found');
    const pdf = await renderRequest(r, { draft: false, docNo: 'ที่ สพยท. 051/2569', issuedAt: new Date(), signer: { name: 'ผู้ลงนามทดสอบ ระบบเอกสาร', position: 'นายกสมาคมพัฒนาเยาวชนมุสลิมไทย' } });
    fs.writeFileSync(process.argv[3], pdf);
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
