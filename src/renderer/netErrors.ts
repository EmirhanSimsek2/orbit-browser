import type { TabErrorState } from '../shared/types';

/** Common Chromium net error codes: name kept visible for searching, explanation in Turkish. */
const NET_ERRORS: Record<number, [name: string, text: string]> = {
  [-2]: ['ERR_FAILED', 'Sayfa yüklenemedi.'],
  [-6]: ['ERR_FILE_NOT_FOUND', 'Dosya bulunamadı.'],
  [-7]: ['ERR_TIMED_OUT', 'Site yanıt vermekte çok gecikti.'],
  [-10]: ['ERR_ACCESS_DENIED', 'Bu adrese erişim engellendi.'],
  [-15]: ['ERR_SOCKET_NOT_CONNECTED', 'Siteyle bağlantı kurulamadı.'],
  [-20]: ['ERR_BLOCKED_BY_CLIENT', 'İstek tarayıcı tarafından engellendi. Reklam engelleyici neden olmuş olabilir.'],
  [-21]: ['ERR_NETWORK_CHANGED', 'Ağ bağlantısı değişti. Yeniden deneyin.'],
  [-27]: ['ERR_BLOCKED_BY_RESPONSE', 'Site bu sayfanın burada açılmasına izin vermiyor.'],
  [-100]: ['ERR_CONNECTION_CLOSED', 'Site bağlantıyı beklenmedik şekilde kapattı.'],
  [-101]: ['ERR_CONNECTION_RESET', 'Bağlantı kesildi. Yeniden deneyin.'],
  [-102]: ['ERR_CONNECTION_REFUSED', 'Site bağlantıyı reddetti. Sunucu çalışmıyor olabilir.'],
  [-103]: ['ERR_CONNECTION_ABORTED', 'Bağlantı yarıda kesildi.'],
  [-104]: ['ERR_CONNECTION_FAILED', 'Siteyle bağlantı kurulamadı.'],
  [-105]: ['ERR_NAME_NOT_RESOLVED', 'Bu adreste bir site bulunamadı. Adresi doğru yazdığınızdan emin olun.'],
  [-106]: ['ERR_INTERNET_DISCONNECTED', 'İnternet bağlantısı yok.'],
  [-107]: ['ERR_SSL_PROTOCOL_ERROR', 'Siteyle güvenli bağlantı kurulamadı.'],
  [-109]: ['ERR_ADDRESS_UNREACHABLE', 'Sitenin sunucusuna ulaşılamıyor.'],
  [-113]: ['ERR_SSL_VERSION_OR_CIPHER_MISMATCH', 'Site desteklenmeyen bir güvenlik protokolü kullanıyor.'],
  [-118]: ['ERR_CONNECTION_TIMED_OUT', 'Site yanıt vermekte çok gecikti.'],
  [-130]: ['ERR_PROXY_CONNECTION_FAILED', 'Proxy sunucusuna bağlanılamadı. Proxy ayarlarını kontrol edin.'],
  [-137]: ['ERR_NAME_RESOLUTION_FAILED', 'Site adresi çözümlenemedi. DNS veya internet bağlantısını kontrol edin.'],
  [-138]: ['ERR_NETWORK_ACCESS_DENIED', 'Ağ erişimi engellendi. Güvenlik duvarını kontrol edin.'],
  [-200]: ['ERR_CERT_COMMON_NAME_INVALID', 'Sitenin güvenlik sertifikası bu adrese ait değil.'],
  [-201]: ['ERR_CERT_DATE_INVALID', 'Sitenin güvenlik sertifikasının tarihi geçersiz. Bilgisayarınızın saatini de kontrol edin.'],
  [-202]: ['ERR_CERT_AUTHORITY_INVALID', 'Sitenin güvenlik sertifikası güvenilir bir kurumdan alınmamış.'],
  [-206]: ['ERR_CERT_REVOKED', 'Sitenin güvenlik sertifikası iptal edilmiş.'],
  [-207]: ['ERR_CERT_INVALID', 'Sitenin güvenlik sertifikası geçersiz.'],
  [-300]: ['ERR_INVALID_URL', 'Bu adres geçerli değil.'],
  [-301]: ['ERR_DISALLOWED_URL_SCHEME', 'Bu adres türünün açılmasına izin verilmiyor.'],
  [-302]: ['ERR_UNKNOWN_URL_SCHEME', 'Bu adres türü tanınmıyor.'],
  [-310]: ['ERR_TOO_MANY_REDIRECTS', 'Site sizi çok fazla kez yönlendirdi. Site çerezlerini temizlemek işe yarayabilir.'],
  [-312]: ['ERR_UNSAFE_PORT', 'Bu bağlantı noktası güvenlik nedeniyle engellendi.'],
  [-320]: ['ERR_INVALID_RESPONSE', 'Site geçersiz bir yanıt gönderdi.'],
  [-324]: ['ERR_EMPTY_RESPONSE', 'Site hiç veri göndermedi.'],
};

export function describeTabError(error: TabErrorState): { text: string; code: string | null } {
  const known = error.kind === 'load-failed' && error.code ? NET_ERRORS[error.code] : undefined;
  if (known) return { text: known[1], code: `${known[0]} (${error.code})` };
  return { text: error.description, code: error.code ? String(error.code) : null };
}
