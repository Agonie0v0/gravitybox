import type { AppInfo, LiveStatus, UiConfig } from './types';

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const URL_CRED_RE = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^\s/@]+@/g;
const UNIX_HOME_RE = /(\/(?:Users|home)\/)[^/\s]+/g;
const WIN_HOME_RE = /([A-Za-z]:\\Users\\)[^\\\s]+/gi;

export function sanitizeDiagnosticError(raw: string | null | undefined): string {
  let text = String(raw ?? '')
    .replace(/\r?\n/g, ' ')
    .trim();
  if (!text) return 'none';
  text = text
    .replace(EMAIL_RE, '***@***')
    .replace(URL_CRED_RE, '$1***@')
    .replace(UNIX_HOME_RE, '$1<redacted>')
    .replace(WIN_HOME_RE, '$1<redacted>');
  if (text.length > 160) {
    text = `${text.slice(0, 157)}...`;
  }
  return text;
}

export function buildDiagnosticSummary(params: {
  version: string;
  targetAppDisplay: string;
  appInfo: AppInfo | null;
  status: LiveStatus;
  config: UiConfig;
  reachable: boolean;
  locale: string;
  sshHostCount: number;
}): string {
  const { version, targetAppDisplay, appInfo, status, config, reachable, locale, sshHostCount } = params;
  const osLabel = appInfo?.osLabel || 'Windows x64';
  const hudState = (status.hudEnabled ?? config.hudEnabled) ? 'on' : 'off';
  const i18nState = (status.translationEnabled ?? status.mode !== 'paused') ? 'on' : 'off';
  const dictVer = status.dictionaryBaseVersion || status.dictionaryVersion || 'unknown';
  const dictSync = config.autoDictionarySyncEnabled ? 'auto' : 'builtin-only';
  const proxyMode = config.antigravityProxyMode || 'off';
  const refreshLabel = config.quotaRefreshMinutes === 0 ? 'manual' : `${config.quotaRefreshMinutes}m`;
  const rawErr = status.connectionError || status.dictionaryError || '';
  const errSummary = sanitizeDiagnosticError(rawErr);

  return [
    'GravityBox Diagnostics (Redacted)',
    `- App: GravityBox v${version} [Windows x64]`,
    `- OS: ${osLabel}`,
    `- Target: ${targetAppDisplay}`,
    `- Connection: ${status.mode || 'unknown'} | Backend: ${reachable ? 'reachable' : 'offline'} | Windows: ${status.windows ?? 0}`,
    `- Features: HUD=${hudState} | i18n=${i18nState} (${locale}) | Dict=${dictVer} (${dictSync})`,
    `- Network: Proxy=${proxyMode} | SSH Hosts=${sshHostCount} | QuotaRefresh=${refreshLabel}`,
    `- Last Error: ${errSummary}`,
  ].join('\n');
}
