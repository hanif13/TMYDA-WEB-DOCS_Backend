// ============================================================
// Videos on web 1 are organised as:
//   หมวดหมู่ (data.categories) — broad topics such as เยาวชน, หัวใจ, อัลกุรอาน; several per video
//                               (the managed list "video", web 2 → จัดการหมวดหมู่)
//   รายการ   (data.program)    — the series a video belongs to, e.g. "ตัฟซีร เชคริฎอ อะหมัด สมะดี"; one per video
//   ตอน      (data.episode)    — optional part of a programme, in a set order, e.g. อัลฟาติหะฮฺ → อัลบะเกาะเราะฮฺ
//   แท็ก     (data.tags)       — free keywords, unchanged
// Programmes and their episodes are kept in order in SiteSetting "videoPrograms"; names already used
// by videos are always listed too (appended), so nothing is hidden.
// ============================================================
import { prisma } from './prisma';

export const PROGRAMS_KEY = 'videoPrograms';
export type Program = { name: string; episodes: string[] };

const MAX_PROGRAMS = 200;
const MAX_EPISODES = 300;
export const cleanName = (v: unknown) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, 80) : '');

function fromStored(raw: unknown): Program[] {
    const list = Array.isArray((raw as any)?.programs) ? (raw as any).programs : [];
    const out: Program[] = [];
    for (const p of list.slice(0, MAX_PROGRAMS)) {
        const name = cleanName(p?.name);
        if (!name || out.some(o => o.name === name)) continue;
        const episodes = Array.isArray(p?.episodes) ? [...new Set<string>(p.episodes.map(cleanName).filter(Boolean))].slice(0, MAX_EPISODES) : [];
        out.push({ name, episodes });
    }
    return out;
}

/** Programmes in their set order, each with its episodes in order (plus names used by videos but not listed). */
export async function getPrograms(): Promise<Program[]> {
    const [row, videos] = await Promise.all([
        prisma.siteSetting.findUnique({ where: { key: PROGRAMS_KEY } }),
        prisma.siteContent.findMany({ where: { type: 'video' }, select: { data: true, date: true }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] }),
    ]);
    const list = fromStored(row?.value);
    for (const v of videos) {
        const d = (v.data ?? {}) as any;
        const program = cleanName(d.program);
        if (!program) continue;
        let p = list.find(x => x.name === program);
        if (!p) { p = { name: program, episodes: [] }; list.push(p); }
        const episode = cleanName(d.episode);
        if (episode && !p.episodes.includes(episode)) p.episodes.push(episode);
    }
    return list;
}

export async function savePrograms(input: unknown): Promise<Program[]> {
    const programs = fromStored({ programs: input });
    await prisma.siteSetting.upsert({ where: { key: PROGRAMS_KEY }, create: { key: PROGRAMS_KEY, value: { programs } as any }, update: { value: { programs } as any } });
    return getPrograms();
}

/** Rewrite every video's programme / episode (rename, or clear with to = ''). */
export async function rewriteVideos(match: { program: string; episode?: string }, set: { program?: string; episode?: string }) {
    const videos = await prisma.siteContent.findMany({ where: { type: 'video' }, select: { id: true, data: true } });
    let n = 0;
    for (const v of videos) {
        const d = (v.data ?? {}) as any;
        if (cleanName(d.program) !== match.program) continue;
        if (match.episode !== undefined && cleanName(d.episode) !== match.episode) continue;
        const next = { ...d, ...(set.program !== undefined ? { program: set.program } : {}), ...(set.episode !== undefined ? { episode: set.episode } : {}) };
        if (!next.program) next.episode = '';
        await prisma.siteContent.update({ where: { id: v.id }, data: { data: next } });
        n++;
    }
    return n;
}

/**
 * Episodes from tags: the tags used by a programme's videos become its episodes (in order of the first
 * video carrying each), and every video of the programme that has no episode yet and exactly one of
 * those tags is placed in it. dryRun only reports what would happen.
 */
export async function episodesFromTags(program: string, dryRun: boolean) {
    const videos = await prisma.siteContent.findMany({ where: { type: 'video' }, select: { id: true, data: true }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] });
    const mine = videos.filter(v => cleanName((v.data as any)?.program) === program);
    const tags: string[] = [];
    for (const v of mine) for (const t of ((v.data as any)?.tags ?? []) as string[]) { const n = cleanName(t); if (n && !tags.includes(n)) tags.push(n); }
    const programs = await getPrograms();
    const current = programs.find(p => p.name === program)?.episodes ?? [];
    const newEpisodes = tags.filter(t => !current.includes(t));
    const all = [...current, ...newEpisodes];
    const toPlace = mine.filter(v => {
        const d = (v.data ?? {}) as any;
        if (cleanName(d.episode)) return false;
        return ((d.tags ?? []) as string[]).map(cleanName).filter(t => all.includes(t)).length === 1;
    });
    if (!dryRun) {
        const next = programs.some(p => p.name === program) ? programs.map(p => (p.name === program ? { ...p, episodes: all } : p)) : [...programs, { name: program, episodes: all }];
        await savePrograms(next);
        for (const v of toPlace) {
            const d = (v.data ?? {}) as any;
            const episode = ((d.tags ?? []) as string[]).map(cleanName).find(t => all.includes(t))!;
            await prisma.siteContent.update({ where: { id: v.id }, data: { data: { ...d, episode } } });
        }
    }
    return { newEpisodes, placed: toPlace.length, videos: mine.length };
}
