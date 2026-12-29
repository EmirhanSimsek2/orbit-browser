import { DEFAULT_UI_LANGUAGE, t, type MessageKey } from '../shared/i18n';
import type { TabErrorState, UiLanguage } from '../shared/types';

/** Common Chromium net error codes: name kept visible for searching, explanation localized. */
const NET_ERRORS: Record<number, [name: string, key: MessageKey]> = {
  [-2]: ['ERR_FAILED', 'netError.2'],
  [-6]: ['ERR_FILE_NOT_FOUND', 'netError.6'],
  [-7]: ['ERR_TIMED_OUT', 'netError.7'],
  [-10]: ['ERR_ACCESS_DENIED', 'netError.10'],
  [-15]: ['ERR_SOCKET_NOT_CONNECTED', 'netError.15'],
  [-20]: ['ERR_BLOCKED_BY_CLIENT', 'netError.20'],
  [-21]: ['ERR_NETWORK_CHANGED', 'netError.21'],
  [-27]: ['ERR_BLOCKED_BY_RESPONSE', 'netError.27'],
  [-100]: ['ERR_CONNECTION_CLOSED', 'netError.100'],
  [-101]: ['ERR_CONNECTION_RESET', 'netError.101'],
  [-102]: ['ERR_CONNECTION_REFUSED', 'netError.102'],
  [-103]: ['ERR_CONNECTION_ABORTED', 'netError.103'],
  [-104]: ['ERR_CONNECTION_FAILED', 'netError.104'],
  [-105]: ['ERR_NAME_NOT_RESOLVED', 'netError.105'],
  [-106]: ['ERR_INTERNET_DISCONNECTED', 'netError.106'],
  [-107]: ['ERR_SSL_PROTOCOL_ERROR', 'netError.107'],
  [-109]: ['ERR_ADDRESS_UNREACHABLE', 'netError.109'],
  [-113]: ['ERR_SSL_VERSION_OR_CIPHER_MISMATCH', 'netError.113'],
  [-118]: ['ERR_CONNECTION_TIMED_OUT', 'netError.118'],
  [-130]: ['ERR_PROXY_CONNECTION_FAILED', 'netError.130'],
  [-137]: ['ERR_NAME_RESOLUTION_FAILED', 'netError.137'],
  [-138]: ['ERR_NETWORK_ACCESS_DENIED', 'netError.138'],
  [-200]: ['ERR_CERT_COMMON_NAME_INVALID', 'netError.200'],
  [-201]: ['ERR_CERT_DATE_INVALID', 'netError.201'],
  [-202]: ['ERR_CERT_AUTHORITY_INVALID', 'netError.202'],
  [-206]: ['ERR_CERT_REVOKED', 'netError.206'],
  [-207]: ['ERR_CERT_INVALID', 'netError.207'],
  [-300]: ['ERR_INVALID_URL', 'netError.300'],
  [-301]: ['ERR_DISALLOWED_URL_SCHEME', 'netError.301'],
  [-302]: ['ERR_UNKNOWN_URL_SCHEME', 'netError.302'],
  [-310]: ['ERR_TOO_MANY_REDIRECTS', 'netError.310'],
  [-312]: ['ERR_UNSAFE_PORT', 'netError.312'],
  [-320]: ['ERR_INVALID_RESPONSE', 'netError.320'],
  [-324]: ['ERR_EMPTY_RESPONSE', 'netError.324'],
};

export function describeTabError(
  error: TabErrorState,
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): { text: string; code: string | null } {
  const known = error.kind === 'load-failed' && error.code ? NET_ERRORS[error.code] : undefined;
  if (known) return { text: t(lang, known[1]), code: `${known[0]} (${error.code})` };
  return { text: error.description, code: error.code ? String(error.code) : null };
}
