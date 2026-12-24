/** The "confirm it's you" prompt (components/ReauthPrompt.tsx). */
export const enReauth = {
  'reauth.title': "Confirm it's you",
  'reauth.subtitle': 'Changes to how you sign in need a recent sign-in.',
  'reauth.body':
    'You signed in a while ago. Confirm with one of the options below and the change you asked for will go through.',
  'reauth.passkey': 'Use a passkey',
  'reauth.passkey.waiting': 'Waiting for passkey…',
  'reauth.passkey.failed': 'Passkey confirmation failed. Use a passkey registered on this account.',
  'reauth.code.send': 'Email me a code',
  'reauth.code.sent': 'We sent a 6-digit code to your email address.',
  'reauth.code.sendFailed': 'Could not send a code. Sign in again instead.',
  'reauth.code.label': 'Code from the email',
  'reauth.code.confirm': 'Confirm',
  'reauth.code.invalid': 'That code is not right or has expired.',
  'reauth.signInAgain': 'Sign in again',
  'reauth.declined': 'Nothing was changed: the confirmation was not completed.',
  'reauth.none':
    'This account has no passkey and no confirmed email address to confirm with. Sign in again, then repeat the change.',
} as const

type Reauth = { readonly [K in keyof typeof enReauth]: string }

export const ruReauth: Partial<Reauth> = {
  'reauth.title': 'Подтвердите, что это вы',
  'reauth.subtitle': 'Чтобы изменить способы входа, нужен недавний вход.',
  'reauth.body':
    'Вы вошли довольно давно. Подтвердите одним из способов ниже, и изменение будет выполнено.',
  'reauth.passkey': 'Использовать passkey',
  'reauth.passkey.waiting': 'Ждём passkey…',
  'reauth.passkey.failed': 'Не удалось подтвердить. Используйте passkey этого аккаунта.',
  'reauth.code.send': 'Прислать код на почту',
  'reauth.code.sent': 'Мы отправили 6-значный код на вашу почту.',
  'reauth.code.sendFailed': 'Не удалось отправить код. Войдите заново.',
  'reauth.code.label': 'Код из письма',
  'reauth.code.confirm': 'Подтвердить',
  'reauth.code.invalid': 'Код неверный или устарел.',
  'reauth.signInAgain': 'Войти заново',
  'reauth.declined': 'Ничего не изменено: подтверждение не завершено.',
  'reauth.none':
    'У аккаунта нет passkey и подтверждённой почты. Войдите заново и повторите изменение.',
}

export const esReauth: Partial<Reauth> = {
  'reauth.title': 'Confirma que eres tú',
  'reauth.subtitle': 'Para cambiar cómo inicias sesión hace falta un inicio de sesión reciente.',
  'reauth.body':
    'Iniciaste sesión hace un rato. Confirma con una de estas opciones y el cambio se aplicará.',
  'reauth.passkey': 'Usar una passkey',
  'reauth.passkey.waiting': 'Esperando la passkey…',
  'reauth.passkey.failed': 'No se pudo confirmar. Usa una passkey de esta cuenta.',
  'reauth.code.send': 'Enviarme un código por correo',
  'reauth.code.sent': 'Enviamos un código de 6 dígitos a tu correo.',
  'reauth.code.sendFailed': 'No se pudo enviar el código. Inicia sesión de nuevo.',
  'reauth.code.label': 'Código del correo',
  'reauth.code.confirm': 'Confirmar',
  'reauth.code.invalid': 'El código no es correcto o caducó.',
  'reauth.signInAgain': 'Iniciar sesión de nuevo',
  'reauth.declined': 'No se cambió nada: la confirmación no se completó.',
  'reauth.none':
    'Esta cuenta no tiene passkey ni correo confirmado. Inicia sesión de nuevo y repite el cambio.',
}

export const ptReauth: Partial<Reauth> = {
  'reauth.title': 'Confirme que é você',
  'reauth.subtitle': 'Para mudar como você entra é preciso ter entrado há pouco.',
  'reauth.body':
    'Você entrou há algum tempo. Confirme com uma das opções abaixo e a alteração será feita.',
  'reauth.passkey': 'Usar uma passkey',
  'reauth.passkey.waiting': 'Aguardando a passkey…',
  'reauth.passkey.failed': 'Não foi possível confirmar. Use uma passkey desta conta.',
  'reauth.code.send': 'Enviar um código por e-mail',
  'reauth.code.sent': 'Enviamos um código de 6 dígitos para o seu e-mail.',
  'reauth.code.sendFailed': 'Não foi possível enviar o código. Entre novamente.',
  'reauth.code.label': 'Código do e-mail',
  'reauth.code.confirm': 'Confirmar',
  'reauth.code.invalid': 'O código está incorreto ou expirou.',
  'reauth.signInAgain': 'Entrar novamente',
  'reauth.declined': 'Nada foi alterado: a confirmação não foi concluída.',
  'reauth.none':
    'Esta conta não tem passkey nem email confirmado. Entre novamente e repita a alteração.',
}
