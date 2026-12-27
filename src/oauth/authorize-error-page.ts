/**
 * What a person sees when GET /oauth/authorize refuses a request it must not
 * redirect (RFC 6749 §4.1.2.1: an unknown client or a redirect URI that is
 * not the client's): a page in their language, in place of the JSON a
 * program gets. Nothing here is interactive and nothing leaves the page: no
 * script, no link to the refused redirect URI, every value escaped.
 */

export type PageLocale = 'en' | 'ru' | 'es' | 'pt';

const LOCALES: readonly PageLocale[] = ['en', 'ru', 'es', 'pt'];

interface Words {
  title: string;
  /** By OAuth error code; `other` for the rest. */
  reason: Record<
    'invalid_client' | 'invalid_request' | 'invalid_target' | 'invalid_scope' | 'temporarily_unavailable' | 'other',
    string
  >;
  nothing: string;
  next: string;
  details: string;
}

const WORDS: Record<PageLocale, Words> = {
  en: {
    title: 'This sign-in request cannot be completed',
    reason: {
      invalid_client: 'The application that sent you here is not registered with INITE, or has been removed.',
      invalid_request: 'The application that sent you here made a request INITE cannot accept.',
      invalid_target: 'The application did not say which service it wants access to, or named one INITE does not know.',
      invalid_scope: 'The application asked for access INITE cannot give it.',
      temporarily_unavailable: 'INITE could not reach the application that sent you here to check it. This is usually temporary.',
      other: 'The application that sent you here made a request INITE cannot accept.',
    },
    nothing: 'You were not signed in to the application and nothing was shared with it.',
    next: 'Go back to the application and start again. If it happens again, send the details below to its support.',
    details: 'Details for support',
  },
  ru: {
    title: 'Этот запрос на вход выполнить нельзя',
    reason: {
      invalid_client: 'Приложение, которое вас сюда направило, не зарегистрировано в INITE или удалено.',
      invalid_request: 'Приложение, которое вас сюда направило, прислало запрос, который INITE не может принять.',
      invalid_target: 'Приложение не указало, к какому сервису просит доступ, или назвало сервис, которого INITE не знает.',
      invalid_scope: 'Приложение запросило доступ, который INITE не может ему выдать.',
      temporarily_unavailable: 'INITE не удалось связаться с приложением, которое вас сюда направило, чтобы его проверить. Обычно это временно.',
      other: 'Приложение, которое вас сюда направило, прислало запрос, который INITE не может принять.',
    },
    nothing: 'Вход в приложение не выполнен, и ему ничего не передано.',
    next: 'Вернитесь в приложение и начните заново. Если это повторится, отправьте сведения ниже в его поддержку.',
    details: 'Сведения для поддержки',
  },
  es: {
    title: 'Esta solicitud de inicio de sesión no se puede completar',
    reason: {
      invalid_client: 'La aplicación que te envió aquí no está registrada en INITE o fue eliminada.',
      invalid_request: 'La aplicación que te envió aquí hizo una solicitud que INITE no puede aceptar.',
      invalid_target: 'La aplicación no indicó a qué servicio quiere acceder, o nombró uno que INITE no conoce.',
      invalid_scope: 'La aplicación pidió un acceso que INITE no puede darle.',
      temporarily_unavailable: 'INITE no pudo contactar con la aplicación que te envió aquí para comprobarla. Suele ser temporal.',
      other: 'La aplicación que te envió aquí hizo una solicitud que INITE no puede aceptar.',
    },
    nothing: 'No iniciaste sesión en la aplicación y no se compartió nada con ella.',
    next: 'Vuelve a la aplicación y empieza de nuevo. Si se repite, envía los detalles de abajo a su soporte.',
    details: 'Detalles para soporte',
  },
  pt: {
    title: 'Este pedido de login não pode ser concluído',
    reason: {
      invalid_client: 'O aplicativo que enviou você para cá não está registrado no INITE ou foi removido.',
      invalid_request: 'O aplicativo que enviou você para cá fez um pedido que o INITE não pode aceitar.',
      invalid_target: 'O aplicativo não disse a qual serviço quer acesso, ou indicou um que o INITE não conhece.',
      invalid_scope: 'O aplicativo pediu um acesso que o INITE não pode dar.',
      temporarily_unavailable: 'O INITE não conseguiu contatar o aplicativo que enviou você para cá para verificá-lo. Costuma ser temporário.',
      other: 'O aplicativo que enviou você para cá fez um pedido que o INITE não pode aceitar.',
    },
    nothing: 'Você não entrou no aplicativo e nada foi compartilhado com ele.',
    next: 'Volte ao aplicativo e comece de novo. Se acontecer outra vez, envie os detalhes abaixo ao suporte dele.',
    details: 'Detalhes para o suporte',
  },
};

function primary(tag: string): string {
  return tag.trim().toLowerCase().split(/[-_;]/)[0] ?? '';
}

function firstKnown(tags: readonly string[]): PageLocale | undefined {
  for (const tag of tags) {
    const code = primary(tag);
    if ((LOCALES as readonly string[]).includes(code)) return code as PageLocale;
  }
  return undefined;
}

/** `ui_locales` of the request, then the sign-in pages' cookie, then the browser's languages. */
export function pageLocale(source: { uiLocales?: unknown; cookie?: unknown; acceptLanguage?: unknown }): PageLocale {
  const asked = typeof source.uiLocales === 'string' ? firstKnown(source.uiLocales.split(/\s+/)) : undefined;
  if (asked) return asked;
  const cookie = typeof source.cookie === 'string' ? /(?:^|;\s*)inite\.locale=([a-z]{2})/.exec(source.cookie)?.[1] : undefined;
  const kept = cookie ? firstKnown([cookie]) : undefined;
  if (kept) return kept;
  const browser = typeof source.acceptLanguage === 'string' ? firstKnown(source.acceptLanguage.split(',')) : undefined;
  return browser ?? 'en';
}

/** A browser navigation: it asks for HTML first and does not ask for JSON. */
export function wantsHtml(accept: unknown): boolean {
  if (typeof accept !== 'string') return false;
  const types = accept.split(',').map((part) => part.trim().split(';')[0]?.toLowerCase());
  const html = types.indexOf('text/html');
  const json = types.indexOf('application/json');
  return html !== -1 && (json === -1 || html < json);
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

export function authorizeErrorPage(locale: PageLocale, error: string, description: string): string {
  const w = WORDS[locale];
  const reason = (w.reason as Record<string, string>)[error] ?? w.reason.other;
  const detail = [error, description].filter(Boolean).join(': ').slice(0, 300);
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(w.title)}</title>
<style>
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#fafafa;color:#18181b;line-height:1.5}
main{max-width:28rem;margin:0 auto;padding:4rem 1.25rem}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 .75rem;letter-spacing:-.01em}
p{margin:.5rem 0;font-size:.95rem}
.muted{color:#52525b}
.box{margin-top:1.5rem;padding:.75rem 1rem;border:1px solid #d4d4d8;border-radius:.5rem;background:#fff}
.box b{display:block;font-size:.75rem;font-weight:600;color:#52525b;margin-bottom:.25rem}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.8rem;word-break:break-word}
@media (prefers-color-scheme:dark){body{background:#08090a;color:#f4f4f5}.muted,.box b{color:#a1a1aa}.box{background:#111214;border-color:#2a2b2f}}
</style>
</head>
<body>
<main>
<h1>${escapeHtml(w.title)}</h1>
<p>${escapeHtml(reason)}</p>
<p class="muted">${escapeHtml(w.nothing)}</p>
<p class="muted">${escapeHtml(w.next)}</p>
<div class="box"><b>${escapeHtml(w.details)}</b><code>${escapeHtml(detail)}</code></div>
</main>
</body>
</html>
`;
}
