import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { removeFiles, storagePathFromUrl } from './file-storage';

export { storagePathFromUrl };

/** Collect every stored-file URL (Supabase or <api>/files/...) found anywhere inside a value. */
export function collectStorageUrls(value: unknown): string[] {
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
    const re = /https?:\/\/[^\s"'\\]+\/(?:storage\/v1\/object\/public\/uploads|files)\/[^\s"'\\]+/g;
    return Array.from(new Set(text.match(re) || []));
}

/** Count how many records in the database still point at this file. */
async function countReferences(path: string): Promise<number> {
    const fileName = path.split('/').pop() || path;
    const pattern = `%${fileName}%`;
    const rows = await prisma.$queryRaw<{ n: bigint }[]>(Prisma.sql`
        SELECT
            (SELECT count(*) FROM "Document" WHERE "filePath" LIKE ${pattern})
          + (SELECT count(*) FROM "Project" WHERE array_to_string("summaryImages", ' ') LIKE ${pattern})
          + (SELECT count(*) FROM "Transaction" WHERE "slipUrl" LIKE ${pattern})
          + (SELECT count(*) FROM "CommitteeMember" WHERE "photoUrl" LIKE ${pattern})
          + (SELECT count(*) FROM "Member" WHERE "photoUrl" LIKE ${pattern})
          + (SELECT count(*) FROM "DocumentRequest" WHERE coalesce("pdfPath", '') || ' ' || "fields"::text LIKE ${pattern})
          + (SELECT count(*) FROM "SiteNews" WHERE coalesce("coverUrl", '') || ' ' || array_to_string("images", ' ') LIKE ${pattern})
          + (SELECT count(*) FROM "SiteAnnouncement" WHERE "pdfUrl" LIKE ${pattern})
          + (SELECT count(*) FROM "SiteBanner" WHERE "imageUrl" LIKE ${pattern})
          + (SELECT count(*) FROM "SiteContent" WHERE coalesce("coverUrl", '') || ' ' || coalesce("fileUrl", '') || ' ' || "data"::text LIKE ${pattern})
          + (SELECT count(*) FROM "SiteSetting" WHERE "value"::text LIKE ${pattern})
          + (SELECT count(*) FROM "User" WHERE coalesce("signatureUrl", '') LIKE ${pattern})
          + (SELECT count(*) FROM "MediaPost" WHERE array_to_string("attachmentUrls", ' ') LIKE ${pattern})
          + (SELECT count(*) FROM "ApprovalStep" WHERE coalesce("signatureUrl", '') || ' ' || array_to_string("attachmentUrls", ' ') LIKE ${pattern})
          AS n
    `);
    return Number(rows[0]?.n ?? 0);
}

/**
 * Delete stored files once nothing in the database references them anymore.
 * Call this AFTER the database record was deleted/updated. Never throws — a failed cleanup
 * must not fail the user's request; it only leaves a stray file behind.
 */
export async function deleteUnreferencedFiles(urls: unknown[]): Promise<void> {
    try {
        const paths = Array.from(new Set(urls.map(storagePathFromUrl).filter((p): p is string => !!p)));
        const toRemove: string[] = [];
        for (const path of paths) {
            if ((await countReferences(path)) === 0) toRemove.push(path);
        }
        if (toRemove.length === 0) return;
        await removeFiles(toRemove);
        console.log(`[storage-cleanup] removed ${toRemove.length} file(s):`, toRemove);
    } catch (err: any) {
        console.error('[storage-cleanup] error:', err?.message || err);
    }
}
