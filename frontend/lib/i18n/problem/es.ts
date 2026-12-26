import type { enProblem } from './en'

export const esProblem: { readonly [K in keyof typeof enProblem]: string } = {
  'problem.validation_failed': 'Algunos campos no están bien rellenados. Revísalos e inténtalo de nuevo.',
  'problem.validation_failed.fields': 'Revisa y corrige: {fields}.',
  'problem.invalid_request': 'La solicitud no fue aceptada. Revisa lo que escribiste e inténtalo de nuevo.',
  'problem.invalid_code': 'Este código o enlace es incorrecto, caducó o ya se usó. Solicita uno nuevo.',
  'problem.proof_failed': 'La confirmación de tu dispositivo no fue aceptada o llegó demasiado tarde. Empieza de nuevo.',
  'problem.password_breached': 'Esta contraseña aparece en {count} filtraciones de datos conocidas. Elige otra.',
  'problem.password_breached.unknown': 'Esta contraseña aparece en filtraciones de datos conocidas. Elige otra.',
  'problem.blocked_domain': 'Esta dirección de correo no se puede usar aquí. Usa otra dirección.',
  'problem.email_unverified':
    'Esta dirección de correo aún no está confirmada. Abre el enlace del mensaje que te enviamos o regístrate de nuevo para recibir otro.',
  'problem.bad_credentials': 'Correo o contraseña incorrectos. Revísalos e inténtalo de nuevo, o restablece la contraseña.',
  'problem.unauthenticated': 'Tu sesión terminó. Inicia sesión de nuevo.',
  'problem.insufficient_user_authentication': 'Esto requiere un inicio de sesión reciente. Inicia sesión de nuevo y repite la acción.',
  'problem.forbidden': 'No tienes acceso a esto. Si deberías tenerlo, pídeselo a tu administrador.',
  'problem.insufficient_scope': 'Este inicio de sesión no tiene permiso para eso. Inicia sesión de nuevo e inténtalo otra vez.',
  'problem.account_disabled': 'Esta cuenta está desactivada. Escribe a {support} para recuperar el acceso.',
  'problem.challenge_failed': 'No se completó la comprobación de que eres una persona. Complétala e inténtalo de nuevo.',
  'problem.passkey_step_up_required': 'Confirma con tu llave de acceso para continuar.',
  'problem.signup_disabled':
    'No se pueden crear cuentas nuevas de esta forma. Inicia sesión en una cuenta existente o elige otra forma de registrarte.',
  'problem.not_found': 'No encontrado: puede que ya se haya eliminado. Actualiza la página.',
  'problem.method_not_allowed': 'Esta acción no está disponible aquí.',
  'problem.conflict': 'Esto choca con lo que ya está guardado. Actualiza la página e inténtalo de nuevo.',
  'problem.gone': 'Esto ya no está disponible.',
  'problem.payload_too_large': 'Es demasiado para enviarlo de una vez. Acórtalo e inténtalo de nuevo.',
  'problem.unsupported_media_type': 'La página envió algo que el servidor no acepta. Actualiza la página e inténtalo de nuevo.',
  'problem.unprocessable': 'No se pudo realizar tal como se indicó. Revisa lo que escribiste e inténtalo de nuevo.',
  'problem.rate_limited': 'Demasiados intentos. Espera un minuto e inténtalo de nuevo.',
  'problem.rate_limited.when': 'Demasiados intentos. Inténtalo de nuevo {when}.',
  'problem.signup_limited':
    'Los registros nuevos están en pausa por un momento. Inténtalo más tarde o inicia sesión si ya tienes una cuenta.',
  'problem.internal': 'Algo falló de nuestro lado. Inténtalo de nuevo en un momento; si se repite, escribe a {support}.',
  'problem.bad_gateway': 'El servicio no responde en este momento. Inténtalo de nuevo en un momento.',
  'problem.challenge_unavailable': 'Ahora no se puede verificar la comprobación de que eres una persona. Inténtalo de nuevo en un momento.',
  'problem.unavailable': 'El servicio no está disponible en este momento. Inténtalo de nuevo en un momento.',
  'problem.timeout': 'El servicio tardó demasiado en responder. Inténtalo de nuevo en un momento.',
  'problem.unknown': 'No se pudo completar (código: {code}). Inténtalo de nuevo; si se repite, escribe a {support}.',

  'problem.detail.codeAttempts': 'Demasiados códigos incorrectos. Solicita un código nuevo.',
  'problem.detail.password': 'La contraseña no es correcta. Inténtalo de nuevo.',
  'problem.detail.passwordRules': 'La contraseña necesita al menos 8 caracteres, una mayúscula y un dígito.',
  'problem.detail.emailTaken': 'Esa dirección ya pertenece a otra cuenta. Usa otra.',
  'problem.detail.lastWayIn':
    'Es la única forma de entrar en la cuenta. Añade primero un correo, una contraseña o una llave de acceso y después quítala.',
  'problem.second_factor_required':
    'Esta cuenta inicia sesión con un segundo paso y esta forma de entrar no puede pedirlo. Inicia sesión con tu contraseña o una llave de acceso en la página de inicio de sesión.',
  'problem.detail.secondStepGone':
    'Este inicio de sesión ya no espera un código. Inicia sesión de nuevo.',
  'problem.detail.totpNotSetUp':
    'La verificación en dos pasos no está configurada en esta cuenta.',
  'problem.detail.totp': 'El código no es correcto. Abre la app de autenticación e introduce el código actual.',
  'problem.detail.walletTaken': 'Esta billetera ya está vinculada a otra cuenta.',
  'problem.detail.passkeyTaken': 'Esta llave de acceso ya está registrada.',
  'problem.detail.passkeyOnlyWay':
    'Esta llave de acceso es la única forma de entrar en la cuenta. Añade antes un correo, una contraseña u otra llave de acceso.',
  'problem.detail.passkeyExpired': 'La solicitud de llave de acceso caducó o ya se usó. Inténtalo de nuevo.',
  'problem.detail.passkeyUnverified': 'No se pudo verificar la llave de acceso. Inténtalo de nuevo o inicia sesión de otra forma.',
  'problem.detail.passkeyNotSaved': 'No se pudo guardar la llave de acceso. Inténtalo de nuevo.',
  'problem.detail.sameBrowser': 'Abre este enlace en el navegador donde tienes iniciada la sesión de la cuenta.',
  'problem.detail.deviceCode': 'No se encontró el código o ya caducó. Revísalo o empieza de nuevo en el dispositivo.',
  'problem.detail.passkeyUnknown':
    'Esta llave de acceso no está registrada para iniciar sesión aquí. Inicia sesión con un código por correo y luego añade una llave de acceso en los ajustes de la cuenta.',
  'problem.detail.passkeyCounter':
    'Esta llave de acceso fue rechazada: su contador de usos retrocedió, lo que ocurre cuando se usa una copia del autenticador. Inicia sesión de otra forma y elimínala.',

  'problem.field.email': 'correo electrónico',
  'problem.field.password': 'contraseña',
  'problem.field.name': 'nombre',
  'problem.field.code': 'código',

  'passkey.closed.signin':
    'No se usó ninguna llave de acceso: la ventana se cerró o caducó, o este dispositivo no tiene una llave de acceso para este sitio. Inténtalo de nuevo o inicia sesión con un código por correo.',
  'passkey.closed.create': 'La llave de acceso no se creó: la ventana se cerró o caducó. Inténtalo de nuevo.',
  'passkey.closed.confirm': 'Sin confirmar: la ventana se cerró o caducó. Inténtalo de nuevo.',
  'passkey.failed.signin':
    'No se pudo iniciar sesión con la llave de acceso. Inténtalo de nuevo o inicia sesión de otra forma.',
  'passkey.failed.create': 'La llave de acceso no se creó. Inténtalo de nuevo.',
  'passkey.failed.confirm': 'No se pudo confirmar con la llave de acceso. Inténtalo de nuevo.',
  'passkey.exists': 'Este dispositivo ya tiene una llave de acceso para esta cuenta.',
  'passkey.insecureAddress': 'Las llaves de acceso no se pueden usar en esta dirección.',
  'passkey.deviceUnsupported':
    'Este dispositivo no puede crear el tipo de llave de acceso que este sitio necesita (protegida con bloqueo de pantalla, PIN o biometría).',
  'passkey.browserUnsupported': 'Este navegador no admite llaves de acceso.',

  'stepUp.title': 'Confirma que eres tú',
  'stepUp.subtitle':
    'Te enviamos por correo un código de seguridad de 6 dígitos. Introdúcelo para continuar.',
  'stepUp.field': 'Código de 6 dígitos',
  'stepUp.cta': 'Verificar y continuar',
  'stepUp.cta.loading': 'Verificando…',
  'stepUp.resend': 'Enviar el código de nuevo',
  'stepUp.resend.loading': 'Enviando…',
  'stepUp.sent': 'Código enviado. Revisa tu correo.',
  'stepUp.sendFailed': 'No se pudo enviar el código. Revisa la conexión e inténtalo de nuevo.',
  'stepUp.enterCode': 'Introduce el código de 6 dígitos',
  'stepUp.verified': 'Confirmado',
  'stepUp.invalid': 'El código es incorrecto o caducó. Pide uno nuevo.',
  'consent.error.generic': 'No se pudo completar el inicio de sesión en esta aplicación.',
  'consent.error.nothingGranted':
    'No se compartió nada con la aplicación. Inténtalo de nuevo o vuelve a la aplicación y empieza otra vez.',
  'consent.error.retry': 'Intentar de nuevo',
}
