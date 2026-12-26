import type { enSignin } from './en'

export const esSignin: { readonly [K in keyof typeof enSignin]: string } = {
  'common.language': 'Idioma',
  'form.password.show': 'Mostrar contraseña',
  'form.password.hide': 'Ocultar contraseña',
  'form.name.placeholder': 'Tu nombre',
  'validation.password.rule': 'Al menos 8 caracteres.',
  'auth.resend.code': 'Enviar un código nuevo',
  'auth.resend.link': 'Enviar el enlace de nuevo',
  'auth.resend.wait': 'Enviar de nuevo en {seconds} s',
  'auth.resend.sent': 'Enviado de nuevo. Revisa tu correo.',
  'auth.passkey.title.create': 'Crear una llave de acceso',
  'auth.passkey.subtitle.create':
    'Confirma tu correo con un código y luego guarda una llave de acceso en este dispositivo',
  'auth.passkey.cta.signin': 'Iniciar sesión con una llave de acceso',
  'auth.passkey.hint.login':
    'Tu navegador ofrece las llaves de acceso guardadas para este sitio. ¿No hay ninguna en este dispositivo? Inicia sesión con un código por correo y añade una en los ajustes de la cuenta.',
  'auth.passkey.code.sent':
    'Enviamos un código de 6 dígitos a {email}. Introdúcelo y luego confirma la llave de acceso en tu dispositivo.',
  'auth.passkey.cta.confirm': 'Confirmar y crear la llave de acceso',
  'auth.passkey.cta.creating': 'Creando tu llave de acceso…',
  'auth.passkey.failed.body':
    'Has iniciado sesión, pero la llave de acceso no se creó. Inténtalo de nuevo o continúa y añade una más tarde en los ajustes de la cuenta.',
  'auth.passkey.skip': 'Continuar sin llave de acceso',
  'auth.passkey.success.signin': 'Sesión iniciada',
  'auth.passkey.success.added': 'Llave de acceso añadida',
  'auth.passkey.safariHint': 'En Safari e iOS, elige «Este dispositivo» para usar Touch ID o Face ID.',
  'auth.wallet.title': 'Inicia sesión con tu billetera',
  'auth.wallet.subtitle':
    'Conecta tu billetera Web3 y firma un mensaje. Sin contraseña, sin transacción y sin comisión.',
  'auth.wallet.cta': 'Conectar la billetera y firmar',
  'auth.wallet.waiting': 'Esperando a la billetera…',
  'auth.wallet.which': '¿Qué billetera?',
  'auth.wallet.none.title': 'No se encontró ninguna billetera Ethereum',
  'auth.wallet.none.body':
    'Este navegador no tiene una billetera Web3 (como MetaMask). Instala una y recarga la página, o abre esta página en el navegador de tu app de billetera.',
  'auth.wallet.none.other': 'También puedes volver e iniciar sesión con un código por correo o una llave de acceso.',
  'auth.wallet.rejected':
    'La solicitud se rechazó en la billetera, así que no se firmó nada. Pulsa el botón para intentarlo de nuevo.',
  'auth.wallet.failed':
    'La billetera no completó el inicio de sesión. Desbloquéala e inténtalo de nuevo, o inicia sesión de otra forma.',
  'auth.magic.land.body': 'Confirma para terminar de iniciar sesión con el enlace de tu correo.',
  'auth.magic.land.verifying': 'Comprobando el enlace…',
  'auth.magic.land.verifyingBody': 'Esto tarda un momento.',
  'auth.magic.land.created': 'Cuenta creada',
  'auth.magic.land.signedIn': 'Sesión iniciada',
  'auth.magic.land.redirecting': 'Te llevamos a tu cuenta…',
  'auth.magic.land.passkeyHint':
    'Puedes añadir una llave de acceso en los ajustes de la cuenta para iniciar sesión más rápido.',
  'auth.magic.land.failed': 'Este enlace no funcionó',
  'auth.magic.land.failedNext':
    'Un enlace de inicio de sesión funciona una sola vez y durante 15 minutos. Solicita uno nuevo en la página de inicio de sesión.',
  'auth.magic.land.missing': 'El enlace está incompleto. Ábrelo de nuevo desde el correo.',
  'auth.magic.land.newLink': 'Obtener un enlace nuevo',
  'auth.reset.error.link': 'Este enlace de restablecimiento caducó o ya se usó. Solicita uno nuevo.',
  'auth.reset.requestNew': 'Solicitar un enlace nuevo',
}
