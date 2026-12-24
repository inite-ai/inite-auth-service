import type { Dict } from '../dictionary'

/** Páginas que abren los enlaces de los correos y la respuesta del registro. Merged into `es` by ../es.ts. */
export const esMail: Partial<Dict> = {
  'mail.signup.sent.title': 'Revisa tu correo',
  'mail.signup.sent.body':
    'Si {email} se puede registrar, va en camino un enlace para confirmarlo. Si la dirección ya tiene una cuenta, el correo lo dice. Abre el enlace en este navegador para conservar la contraseña que acabas de elegir.',
  'mail.signup.sent.nothing': '¿Ningún correo después de unos minutos?',
  'mail.signup.sent.allow': 'Permitir de nuevo el correo a esta dirección y reenviar',
  'mail.signup.sent.allowHint':
    'Úsalo si alguna vez respondiste "no fui yo" a un correo nuestro. Funciona una vez por dirección.',
  'mail.signup.sent.allowed': 'Listo. Si la dirección estaba retenida, va en camino un correo nuevo.',
  'mail.signup.sent.signIn': 'Ir a iniciar sesión',
  'mail.verify.title': 'Confirma tu dirección de correo',
  'mail.verify.body': 'Pulsa el botón para confirmar que esta dirección es tuya.',
  'mail.verify.cta': 'Confirmar esta dirección',
  'mail.verify.loading': 'Confirmando…',
  'mail.verify.missing': 'Este enlace está incompleto. Ábrelo de nuevo desde el correo.',
  'mail.verify.done.title': 'Dirección confirmada',
  'mail.verify.done.kept': 'Tu dirección está confirmada. Vuelve a la pestaña en la que te registraste e inicia sesión allí, o inicia sesión aquí.',
  'mail.verify.done.setPassword':
    'Tu dirección está confirmada. Este no es el navegador en el que se creó la cuenta, así que, por tu seguridad, se eliminó su contraseña. Define una nueva para continuar.',
  'mail.verify.done.changed': 'Tu dirección de correo se cambió. Inicia sesión de nuevo para continuar.',
  'mail.verify.signIn': 'Iniciar sesión',
  'mail.verify.setPassword': 'Definir una contraseña nueva',
  'mail.verify.failed.title': 'Este enlace no funcionó',
  'mail.verify.failed.body': 'Puede haber caducado o haberse usado ya. Inicia sesión para enviar uno nuevo.',
  'mail.notMe.title': '¿No fuiste tú?',
  'mail.notMe.body':
    'Alguien escribió tu dirección de correo en INITE. Si no fuiste tú, pulsa el botón: eliminamos lo que se empezó con tu dirección y no volvemos a escribirle.',
  'mail.notMe.cta': 'No fui yo',
  'mail.notMe.loading': 'Procesando…',
  'mail.notMe.done.title': 'Listo',
  'mail.notMe.done.body':
    'No queda nada con tu dirección y no volveremos a escribirle. Si alguna vez quieres una cuenta, inicia un registro y elige "Permitir de nuevo el correo a esta dirección".',
  'mail.notMe.failed.title': 'Este enlace ya no es válido',
  'mail.notMe.failed.body': 'Ya se usó o caducó. Puedes ignorar el correo: nada ocurre sin ti.',
  'mail.notMe.missing': 'Este enlace está incompleto. Ábrelo de nuevo desde el correo.',
}
