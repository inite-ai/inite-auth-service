import type { MailTexts } from './en';
import { utcParts } from './date-parts';

/**
 * Los correos en español (neutro, de América Latina). De «tú», como las
 * páginas de inicio de sesión (frontend/lib/i18n/es.ts); passkey es
 * «llave de acceso».
 */
const MONTHS = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

/** «4 de marzo de 2031 a las 10:30 UTC». */
function dateTime(at: Date): string {
  const { day, month, year, time } = utcParts(at);
  return `${day} de ${MONTHS[month]} de ${year} a las ${time} UTC`;
}

export const es: MailTexts = {
  lang: 'es',
  dateTime,
  hi: (name) => (name ? `Hola, ${name}:` : 'Hola:'),
  ifYou: 'Si fuiste tú, no tienes que hacer nada.',
  footer: {
    rights: (year) => `© ${year} INITE. Todos los derechos reservados.`,
    questions: '¿Tienes preguntas? Escríbenos a ',
    privacy: 'Política de privacidad',
    terms: 'Términos del servicio',
    automated: 'Este es un mensaje automático; no respondas a este correo.',
  },
  notMe: {
    lead: '¿No fuiste tú?',
    link: 'No fui yo',
    tail: ': eliminamos lo que se haya iniciado con esta dirección y no volvemos a escribirle.',
  },
  welcome: {
    subject: '[INITE] Te damos la bienvenida: tu cuenta está creada',
    title: 'Te damos la bienvenida a INITE',
    greeting: (name) => (name ? `¡Hola, ${name}!` : '¡Hola!'),
    message: '¡Te damos la bienvenida a INITE! Tu identidad descentralizada ya está lista.',
    intro: 'Con INITE puedes:',
    securityTitle: 'Identidad segura',
    securityDesc: 'Tu identidad está protegida con tecnología descentralizada',
    ecosystemTitle: 'Acceso al ecosistema',
    ecosystemDesc: 'Entra a todos los servicios de INITE con un solo inicio de sesión',
    passkeyTitle: 'Acceso sin contraseña',
    passkeyDesc: 'Configura llaves de acceso para entrar de forma segura y sin contraseña',
    button: 'Comenzar',
    cta: 'Empieza a explorar el ecosistema de INITE',
  },
  passwordReset: {
    subject: '[INITE] Restablece tu contraseña',
    title: 'Restablece tu contraseña',
    greeting: (name) => (name ? `Hola, ${name}:` : 'Hola:'),
    instructions: 'Pediste restablecer tu contraseña. Haz clic en el botón para crear una nueva:',
    button: 'Restablecer contraseña',
    expiry: 'Este enlace vence en 1 hora.',
    security: 'Si no lo pediste, ignora este correo o escribe a soporte si algo te preocupa.',
  },
  magicLink: {
    subject: '[INITE] Tu enlace para iniciar sesión',
    title: 'Inicia sesión en INITE',
    greeting: (name) => (name ? `Hola, ${name}:` : 'Hola:'),
    message: 'Haz clic en el botón para iniciar sesión en tu cuenta de INITE:',
    button: 'Iniciar sesión',
    expiry: 'Este enlace vence en 15 minutos.',
    security: 'Si no lo pediste, ignora este correo o escribe a soporte si algo te preocupa.',
  },
  newDevice: {
    subject: '[INITE] Inicio de sesión desde un dispositivo nuevo',
    title: 'Inicio de sesión desde un dispositivo nuevo',
    greeting: (name) => (name ? `¡Hola, ${name}!` : '¡Hola!'),
    description: 'Detectamos un inicio de sesión en tu cuenta de INITE desde un dispositivo o navegador que no habías usado antes.',
    deviceLabel: 'Dispositivo:',
    unknownDevice: 'dispositivo o navegador nuevo',
    warning: 'Si no fuiste tú, te recomendamos cambiar tu contraseña en la configuración de seguridad.',
  },
  otp: {
    subject: (code) => `[INITE] Tu código de verificación: ${code}`,
    lead: 'Usa este código para seguir iniciando sesión en INITE:',
    expiry: (minutes) =>
      `Este código vence en ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}. Si no lo pediste, puedes ignorar este correo: es posible que alguien haya escrito mal su dirección.`,
  },
  verification: {
    subject: '[INITE] Verifica tu correo electrónico',
    title: 'Verifica tu correo electrónico',
    lead: 'Alguien ingresó esta dirección para crear una cuenta de INITE. Si fuiste tú, confírmala:',
    button: 'Verificar correo',
    copy: 'O copia este enlace:',
    expiry: 'Este enlace vence en 24 horas.',
    ignore: 'Si no lo pediste, puedes ignorar este correo: sin el enlace, la dirección no queda confirmada.',
  },
  emailChangeVerification: {
    subject: '[INITE] Confirma tu nuevo correo electrónico',
    title: 'Confirma el cambio de correo',
    lead: 'Se pidió cambiar el correo electrónico de una cuenta de INITE a esta dirección.',
    confirm: 'Si fuiste tú, confirma el cambio:',
    button: 'Confirmar cambio de correo',
    copy: 'O copia este enlace:',
    where:
      'El enlace completa el cambio solo en un navegador con la sesión de esa cuenta iniciada. Si lo abres en otro lugar, primero te pedirá iniciar sesión en la cuenta.',
    expiry: 'Este enlace vence en 24 horas.',
    ignore:
      'Si no pediste este cambio, puedes ignorar este correo: nada cambia hasta que el enlace se confirme desde esa cuenta.',
  },
  alreadyRegistered: {
    subject: '[INITE] Ya tienes una cuenta',
    title: 'Ya tienes una cuenta',
    lead: 'Alguien intentó crear una cuenta de INITE con esta dirección. Ya tiene una, así que no se creó nada y nada cambió.',
    ifYou: (login, reset) =>
      `Si fuiste tú, <a href="${login}">inicia sesión</a> o <a href="${reset}">restablece tu contraseña</a> si la olvidaste.`,
    ifNot: 'Si no fuiste tú, no tienes que hacer nada.',
  },
  passkeyChanged: {
    subject: (added) => (added ? '[INITE] Se agregó una llave de acceso' : '[INITE] Se eliminó una llave de acceso'),
    title: (added) => (added ? 'Llave de acceso agregada' : 'Llave de acceso eliminada'),
    body: (added) =>
      added
        ? 'Se acaba de agregar una llave de acceso a tu cuenta de INITE.'
        : 'Se acaba de eliminar una llave de acceso de tu cuenta de INITE.',
    ifNot: (account) =>
      `<strong>Si no fuiste tú</strong>, revisa las llaves de acceso y las sesiones de tu cuenta en ${account} y cambia tu contraseña.`,
  },
  passwordChanged: {
    subject: '[INITE] Tu contraseña cambió',
    title: 'Contraseña cambiada',
    body: 'La contraseña de tu cuenta de INITE se acaba de cambiar.',
    ifNot: '<strong>Si no fuiste tú</strong>, tu cuenta puede estar en riesgo. Restablece tu contraseña de inmediato:',
    button: 'Restablecer contraseña',
    orOpen: (link) => `O abre ${link}.`,
  },
  failedLogins: {
    subject: '[INITE] Varios intentos fallidos de inicio de sesión',
    title: 'Intentos fallidos de inicio de sesión',
    body: (count) =>
      `Detectamos <strong>${count} ${count === 1 ? 'intento fallido' : 'intentos fallidos'} de inicio de sesión</strong> en tu cuenta de INITE en los últimos minutos.`,
    ifYou: (reset) => `Si fuiste tú, prueba <a href="${reset}">restablecer tu contraseña</a>.`,
    ifNot: '<strong>Si no fuiste tú</strong>, alguien está intentando entrar a tu cuenta. Te recomendamos:',
    tips: [
      'Cambiar tu contraseña por una que no uses en otro sitio',
      'Activar la verificación en dos pasos en la configuración de seguridad de tu cuenta',
      'Agregar una llave de acceso: ese inicio de sesión resiste el phishing',
    ],
    review: 'Revisar la seguridad de tu cuenta',
  },
  accountLocked: {
    subject: '[INITE] Tu cuenta se bloqueó temporalmente',
    title: 'Cuenta bloqueada',
    body: (until) =>
      `Tu cuenta de INITE se bloqueó temporalmente por demasiados intentos fallidos de inicio de sesión. El bloqueo se levanta solo el <strong>${until}</strong>.`,
    forgot: 'Si olvidaste tu contraseña, restablécela ahora y podrás volver a entrar:',
    button: 'Restablecer contraseña',
    ifNot:
      '<strong>Si no intentaste iniciar sesión</strong>, otra persona está intentando entrar a tu cuenta. Restablece tu contraseña por precaución.',
  },
  consent: {
    subject: (client) => `[INITE] Autorizaste a ${client}`,
    anApplication: 'una aplicación',
    title: 'Autorizaste una aplicación',
    body: (client) =>
      `Acabas de autorizar a <strong>${client}</strong> a acceder a tu cuenta de INITE con estos permisos:`,
    noScopes: '(no se pidieron permisos)',
    revoke: (account) =>
      `Puedes revocar este acceso cuando quieras desde la <a href="${account}">configuración de seguridad de tu cuenta</a>.`,
    ifNot: 'Si no autorizaste esta aplicación, inicia sesión y revoca el acceso de inmediato; después cambia tu contraseña.',
  },
  emailChangeNotice: {
    subject: (done) =>
      done ? '[INITE] Tu correo electrónico cambió' : '[INITE] Se pidió un cambio de correo electrónico',
    title: (done) => (done ? 'Correo electrónico cambiado' : 'Cambio de correo solicitado'),
    body: (done, to) =>
      done
        ? `El correo electrónico de tu cuenta de INITE ahora es <strong>${to}</strong>. Se cerró la sesión en todos los dispositivos.`
        : `Se pidió cambiar el correo electrónico de tu cuenta de INITE a <strong>${to}</strong>. El cambio se aplica cuando se confirme desde la nueva dirección.`,
    ifNot: (done, account) =>
      done
        ? '<strong>Si no fuiste tú</strong>, escribe a soporte ahora.'
        : `<strong>Si no fuiste tú</strong>, inicia sesión en ${account}, cancela el cambio y cambia tu contraseña.`,
  },
};
