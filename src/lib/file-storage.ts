// ============================================================
// File storage — one place for uploading, linking and removing files.
//
// If S3_BUCKET is set, files go to an S3-compatible bucket (Railway Bucket)
// and are served through this API at  <FILES_BASE_URL>/files/<path>.
// Otherwise the old Supabase Storage bucket "uploads" is used (rollback path).
// ============================================================
import { S3Client, PutObjectCommand, DeleteObjectsCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { supabaseAdmin } from './supabase';

const SUPABASE_BUCKET = 'uploads';
const SUPABASE_PUBLIC_PREFIX = `/storage/v1/object/public/${SUPABASE_BUCKET}/`;
const FILES_ROUTE_PREFIX = '/files/';

const useS3 = !!process.env.S3_BUCKET;

const s3 = useS3
    ? new S3Client({
          region: process.env.S3_REGION || 'auto',
          endpoint: process.env.S3_ENDPOINT,
          forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
          credentials: {
              accessKeyId: process.env.S3_ACCESS_KEY_ID || '',
              secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
          },
      })
    : null;

/** Public base URL of this API, e.g. https://api-docs.fityatulhaq.org */
function filesBaseUrl(): string {
    return (process.env.FILES_BASE_URL || `http://localhost:${process.env.PORT || 4000}`).replace(/\/+$/, '');
}

// Types a browser would run as a page (HTML, SVG, scripts). The content type comes from the uploader,
// so these are stored as a plain download instead of being opened as a web page.
const ACTIVE_TYPES = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|text\/javascript|application\/(x-)?javascript)\b/i;

/** Upload a file and return the URL to store in the database. */
export async function uploadFile(path: string, body: Buffer, contentType?: string): Promise<string> {
    const active = !!contentType && ACTIVE_TYPES.test(contentType);
    if (active) contentType = 'application/octet-stream';
    if (s3) {
        await s3.send(new PutObjectCommand({
            Bucket: process.env.S3_BUCKET,
            Key: path,
            Body: body,
            ContentType: contentType,
            ...(active ? { ContentDisposition: 'attachment' } : {}),
        }));
        return `${filesBaseUrl()}${FILES_ROUTE_PREFIX}${path}`;
    }
    const { error } = await supabaseAdmin.storage
        .from(SUPABASE_BUCKET)
        .upload(path, body, { contentType, upsert: true });
    if (error) throw error;
    return supabaseAdmin.storage.from(SUPABASE_BUCKET).getPublicUrl(path).data.publicUrl;
}

/** Short-lived download link for a stored file (S3 only). */
export async function signedDownloadUrl(path: string, expiresInSeconds = 3600): Promise<string> {
    if (!s3) throw new Error('S3 storage is not configured');
    return getSignedUrl(s3, new GetObjectCommand({ Bucket: process.env.S3_BUCKET, Key: path }), {
        expiresIn: expiresInSeconds,
    });
}

/**
 * For server-side rendering (PDFs): our own /files links in a piece of HTML → short-lived signed
 * bucket links, so private files (signatures) load without a staff login. `&` is HTML-escaped.
 */
export async function signOwnFileLinks(html: string, expiresInSeconds = 600): Promise<string> {
    if (!s3) return html;
    const base = `${filesBaseUrl()}${FILES_ROUTE_PREFIX}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`${base}([a-z]+/[A-Za-z0-9._-]+)`, 'g');
    const paths = [...new Set([...html.matchAll(re)].map(m => m[1]))].filter(isSafeStoragePath);
    if (!paths.length) return html;
    const signed = new Map(await Promise.all(paths.map(async p => [p, (await signedDownloadUrl(p, expiresInSeconds)).replace(/&/g, '&amp;')] as const)));
    return html.replace(re, (all, p) => signed.get(p) ?? all);
}

/** Delete files by their path inside the bucket. */
export async function removeFiles(paths: string[]): Promise<void> {
    if (paths.length === 0) return;
    // Local development shares the production bucket — never delete from there.
    if (process.env.STORAGE_DELETE_DISABLED === 'true') {
        console.log('[file-storage] delete skipped (STORAGE_DELETE_DISABLED):', paths);
        return;
    }
    if (s3) {
        await s3.send(new DeleteObjectsCommand({
            Bucket: process.env.S3_BUCKET,
            Delete: { Objects: paths.map(Key => ({ Key })) },
        }));
        return;
    }
    const { error } = await supabaseAdmin.storage.from(SUPABASE_BUCKET).remove(paths);
    if (error) throw error;
}

/** Turn a stored file URL (Supabase public URL or <api>/files/...) into its path inside the bucket. */
export function storagePathFromUrl(url: unknown): string | null {
    if (typeof url !== 'string' || !url) return null;
    for (const prefix of [SUPABASE_PUBLIC_PREFIX, FILES_ROUTE_PREFIX]) {
        const idx = url.indexOf(prefix);
        if (idx !== -1) {
            const path = decodeURIComponent(url.slice(idx + prefix.length).split('?')[0]);
            return path || null;
        }
    }
    return null;
}

/** A file path is safe if it stays inside one of our upload folders. */
export function isSafeStoragePath(path: string): boolean {
    return /^[a-z]+\/[A-Za-z0-9._-]+$/.test(path);
}

export const isUsingS3 = useS3;
