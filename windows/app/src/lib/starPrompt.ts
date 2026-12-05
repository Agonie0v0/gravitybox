const STAR_DISMISSED_KEY = 'gb.starPromptDismissed';
const STAR_SHOWN_VERSIONS_KEY = 'gb.starPromptShownVersions';
const STAR_STORAGE_PROBE_KEY = 'gb.starPromptStorageProbe';
export const MAX_STAR_PROMPT_VERSIONS = 3;
let starPromptWriteFailedInSession = false;

export function isStarPromptStorageAvailable(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(STAR_STORAGE_PROBE_KEY, '1');
    const ok = localStorage.getItem(STAR_STORAGE_PROBE_KEY) === '1';
    localStorage.removeItem(STAR_STORAGE_PROBE_KEY);
    return ok;
  } catch {
    return false;
  }
}

function normalizeVersionKey(raw: string | null | undefined): string {
  if (!raw) return '';
  let cleaned = raw.trim();
  if (/^v/i.test(cleaned)) cleaned = cleaned.slice(1).trim();
  return cleaned;
}

export function readStarPromptDismissed(): boolean {
  try {
    return localStorage.getItem(STAR_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeStarPromptDismissed(): void {
  try {
    localStorage.setItem(STAR_DISMISSED_KEY, '1');
    if (localStorage.getItem(STAR_DISMISSED_KEY) !== '1') {
      starPromptWriteFailedInSession = true;
    }
  } catch {
    starPromptWriteFailedInSession = true;
  }
}

export function isStarPromptRecordCorrupted(): boolean {
  try {
    const rawDismissed = localStorage.getItem(STAR_DISMISSED_KEY);
    if (rawDismissed !== null && rawDismissed !== '' && rawDismissed !== '0' && rawDismissed !== '1') {
      return true;
    }
    const raw = localStorage.getItem(STAR_SHOWN_VERSIONS_KEY);
    if (raw === null || raw === '') return false;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return true;
    return parsed.some((item) => typeof item !== 'string');
  } catch {
    return true;
  }
}

export function readStarPromptShownVersions(): string[] {
  try {
    const raw = localStorage.getItem(STAR_SHOWN_VERSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const key = normalizeVersionKey(item);
      if (key && !out.includes(key)) out.push(key);
      if (out.length >= MAX_STAR_PROMPT_VERSIONS) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function shouldShowUpdateModalStar(version: string | null | undefined, dismissed = readStarPromptDismissed()): boolean {
  if (dismissed || !isStarPromptStorageAvailable()) return false;
  if (starPromptWriteFailedInSession || isStarPromptRecordCorrupted()) return false;
  const key = normalizeVersionKey(version);
  if (!key) return false;
  const shown = readStarPromptShownVersions();
  if (shown.includes(key)) return true;
  return shown.length < MAX_STAR_PROMPT_VERSIONS;
}

export function recordUpdateModalStarShown(version: string | null | undefined): boolean {
  if (!shouldShowUpdateModalStar(version)) return false;
  const key = normalizeVersionKey(version);
  if (!key) return false;
  const shown = readStarPromptShownVersions();
  if (shown.includes(key)) return true;
  const next = [...shown, key].slice(0, MAX_STAR_PROMPT_VERSIONS);
  const serialized = JSON.stringify(next);
  try {
    localStorage.setItem(STAR_SHOWN_VERSIONS_KEY, serialized);
    if (localStorage.getItem(STAR_SHOWN_VERSIONS_KEY) !== serialized) {
      starPromptWriteFailedInSession = true;
      return false;
    }
    return true;
  } catch {
    starPromptWriteFailedInSession = true;
    return false;
  }
}

function isBoilerplateHeading(heading: string): boolean {
  const lower = heading.toLowerCase();
  return (
    lower.includes('sha-256') ||
    lower.includes('sha256') ||
    lower.includes('checksum') ||
    lower.includes('verification') ||
    lower === 'installation' ||
    lower === 'install' ||
    lower.startsWith('installation ') ||
    lower.includes('installation & first launch') ||
    lower.includes('installation and first launch') ||
    lower.includes('manual installation') ||
    lower.includes('manual install') ||
    lower.includes('first launch') ||
    heading.includes('附件校验') ||
    heading.includes('安装与首次打开') ||
    heading.includes('安装说明') ||
    heading.includes('手动安装') ||
    heading === '安装'
  );
}

export function formatReleaseNoteLines(raw: string | null | undefined, fallbackBullet: string): Array<{ bullet: boolean; text: string }> {
  if (!raw || !raw.trim()) {
    return [{ bullet: true, text: fallbackBullet.replace(/^•\s*/, '') }];
  }
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const out: Array<{ bullet: boolean; text: string }> = [];
  let inCodeBlock = false;
  let skipSection = false;

  for (const rawLine of normalized.split('\n')) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock || !trimmed) continue;

    const headingMatch = trimmed.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      const title = headingMatch[1].trim();
      skipSection = isBoilerplateHeading(title);
      if (!skipSection) {
        out.push({ bullet: false, text: title.replace(/\*\*/g, '').replace(/`/g, '') });
      }
      continue;
    }
    if (skipSection) continue;

    if (trimmed.startsWith('- ') || trimmed.startsWith('* ') || trimmed.startsWith('• ')) {
      const body = trimmed.replace(/^[-*•]\s+/, '').replace(/\*\*/g, '').replace(/`/g, '').trim();
      if (body) out.push({ bullet: true, text: body });
    } else {
      const body = trimmed.replace(/\*\*/g, '').replace(/`/g, '').trim();
      if (body) out.push({ bullet: true, text: body });
    }
    if (out.length >= 12) break;
  }

  return out.length > 0 ? out : [{ bullet: true, text: fallbackBullet.replace(/^•\s*/, '') }];
}
