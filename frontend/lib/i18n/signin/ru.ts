import type { enSignin } from './en'

export const ruSignin: { readonly [K in keyof typeof enSignin]: string } = {
  'common.language': 'Язык',
  'form.password.show': 'Показать пароль',
  'form.password.hide': 'Скрыть пароль',
  'form.name.placeholder': 'Ваше имя',
  'validation.password.rule': 'Не меньше 8 символов.',
  'auth.resend.code': 'Отправить новый код',
  'auth.resend.link': 'Отправить ссылку ещё раз',
  'auth.resend.wait': 'Отправить ещё раз через {seconds} с',
  'auth.resend.sent': 'Отправили ещё раз. Проверьте почту.',
  'auth.passkey.title.create': 'Создать passkey',
  'auth.passkey.subtitle.create': 'Подтвердите почту кодом, затем сохраните passkey на этом устройстве',
  'auth.passkey.cta.signin': 'Войти с passkey',
  'auth.passkey.hint.login':
    'Браузер предложит passkey, сохранённые для этого сайта. На этом устройстве нет passkey? Войдите по коду из письма и добавьте его в настройках аккаунта.',
  'auth.passkey.code.sent':
    'Мы отправили 6-значный код на {email}. Введите его, затем подтвердите passkey на устройстве.',
  'auth.passkey.cta.confirm': 'Подтвердить и создать passkey',
  'auth.passkey.cta.creating': 'Создаём passkey…',
  'auth.passkey.failed.body':
    'Вы вошли, но passkey не создан. Попробуйте ещё раз или продолжайте и добавьте его позже в настройках аккаунта.',
  'auth.passkey.skip': 'Продолжить без passkey',
  'auth.passkey.success.signin': 'Вы вошли',
  'auth.passkey.success.added': 'Passkey добавлен',
  'auth.passkey.safariHint':
    'В Safari и на iOS выберите «Это устройство», чтобы использовать Touch ID или Face ID.',
  'auth.wallet.title': 'Вход через кошелёк',
  'auth.wallet.subtitle':
    'Подключите Web3-кошелёк и подпишите сообщение. Без пароля, без транзакции и без комиссии.',
  'auth.wallet.cta': 'Подключить кошелёк и подписать',
  'auth.wallet.waiting': 'Ждём кошелёк…',
  'auth.wallet.which': 'Какой кошелёк?',
  'auth.wallet.none.title': 'Кошелёк Ethereum не найден',
  'auth.wallet.none.body':
    'В этом браузере нет Web3-кошелька (например, MetaMask). Установите его и обновите страницу или откройте эту страницу в браузере приложения-кошелька.',
  'auth.wallet.none.other': 'Можно также вернуться и войти по коду из письма или с passkey.',
  'auth.wallet.rejected':
    'Запрос отклонён в кошельке, ничего не подписано. Нажмите кнопку, чтобы попробовать ещё раз.',
  'auth.wallet.failed':
    'Кошелёк не завершил вход. Разблокируйте его и попробуйте ещё раз или войдите другим способом.',
  'auth.magic.land.body': 'Подтвердите, чтобы завершить вход по ссылке из письма.',
  'auth.magic.land.verifying': 'Проверяем ссылку…',
  'auth.magic.land.verifyingBody': 'Это займёт пару секунд.',
  'auth.magic.land.created': 'Аккаунт создан',
  'auth.magic.land.signedIn': 'Вы вошли',
  'auth.magic.land.redirecting': 'Переходим в ваш аккаунт…',
  'auth.magic.land.passkeyHint': 'В настройках аккаунта можно добавить passkey, чтобы входить быстрее.',
  'auth.magic.land.failed': 'Ссылка не сработала',
  'auth.magic.land.failedNext':
    'Ссылка для входа работает один раз и 15 минут. Запросите новую на странице входа.',
  'auth.magic.land.missing': 'Ссылка неполная. Откройте её из письма ещё раз.',
  'auth.magic.land.newLink': 'Получить новую ссылку',
  'auth.reset.error.link': 'Ссылка для сброса устарела или уже использована. Запросите новую.',
  'auth.reset.requestNew': 'Запросить новую ссылку',
}
