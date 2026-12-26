import { ruSignin } from './signin/ru'
import { ruReauth } from './reauth'
import { ruSecondStep } from './second-step'
import type { Dict } from './dictionary'
import { ruAccount } from './account/ru'
import { ruActivity } from './activity/ru'
import { ruWallet } from './wallet/ru'
import { ruPages } from './pages/ru'
import { ruMail } from './mail/ru'
import { ruProblem } from './problem/ru'

/**
 * Russian translation. Keys missing from this file fall back to
 * English at runtime — so a partial translation always renders
 * something, never an empty span.
 *
 * Translator notes:
 * - "passkey" is left untransliterated (industry term).
 * - "Magic link" → "Magic-ссылка" (mixed-script is common in RU UX).
 * - {count}-style placeholders are interpolated by the i18n provider;
 *   keep the curly braces and the variable name exactly.
 */
export const ru: Partial<Dict> = {
  'common.signIn': 'Войти',
  'common.signOut': 'Выйти',
  'common.signUp': 'Зарегистрироваться',
  'common.cancel': 'Отмена',
  'common.save': 'Сохранить',
  'common.continue': 'Продолжить',
  'common.loading': 'Загрузка…',
  'common.email': 'Email',
  'common.password': 'Пароль',
  'common.name': 'Имя',
  'common.account': 'Аккаунт',
  'common.admin': 'Админка',

  'auth.welcome.title': 'Вход в INITE',
  'auth.welcome.subtitle': 'Выберите способ входа',
  'auth.method.passkey': 'Passkey',
  'auth.method.passkey.hint': 'Touch ID, Face ID или аппаратный ключ',
  'auth.method.magic': 'Magic-ссылка',
  'auth.method.magic.hint': 'Пришлём ссылку на почту',
  'auth.method.password': 'Пароль',
  'auth.method.password.hint': 'Классический вход по почте и паролю',
  'auth.recommended': 'Рекомендуем',
  'auth.method.otp': 'Код на почту',
  'auth.method.otp.hint': 'Пришлём одноразовый 6-значный код',
  'auth.method.wallet': 'Кошелёк Ethereum',
  'auth.method.wallet.hint': 'Вход через Web3-кошелёк',

  'auth.hero.login.subtitle': 'Выберите, как войти.',
  'auth.hero.register.title': 'Создайте аккаунт INITE',
  'auth.hero.register.subtitle':
    'Выберите способ регистрации — другие можно добавить позже.',
  'auth.hero.forClient': 'для',
  'auth.stepUp.notice':
    'Этому приложению нужен более высокий уровень защиты. Войдите заново через passkey или второй фактор.',
  'auth.stepUp.otherMethod': 'Другой способ входа',
  'auth.account.title': 'Выберите аккаунт',
  'auth.account.signedInAs': 'Вы вошли как',
  'auth.account.noEmail': 'аккаунт без email',
  'auth.account.wantedNotice': 'Приложение запросило вход как {email}. Переключитесь на него или продолжите с текущим аккаунтом.',
  'auth.account.continueAs': 'Продолжить как {email}',
  'auth.account.continue': 'Продолжить с этим аккаунтом',
  'auth.account.useWanted': 'Войти как {email}',
  'auth.account.useAnother': 'Другой аккаунт',
  'auth.allMethods': 'Все способы',
  'auth.switch.haveAccount': 'Уже есть аккаунт?',
  'auth.switch.signIn': 'Войти',
  'auth.switch.noAccount': 'Нет аккаунта?',
  'auth.switch.create': 'Создать',
  'auth.legal.prefix': 'Продолжая, вы принимаете',
  'auth.legal.terms': 'Условия использования',
  'auth.legal.and': 'и',
  'auth.legal.privacy': 'Политику конфиденциальности',

  'auth.otp.title.request': 'Вход по коду',
  'auth.otp.title.verify': 'Введите код',
  'auth.otp.subtitle.request': 'Пришлём на почту одноразовый 6-значный код.',
  'auth.otp.subtitle.verify': 'Мы отправили 6-значный код на {email}.',
  'auth.otp.field.email': 'Почта',
  'auth.otp.field.code': 'Код из 6 цифр',
  'auth.otp.cta.send': 'Отправить код',
  'auth.otp.cta.sending': 'Отправляем…',
  'auth.otp.cta.verify': 'Проверить и войти',
  'auth.otp.cta.verifying': 'Проверяем…',
  'auth.otp.useDifferent': 'Другая почта',
  'auth.otp.sent': 'Код отправлен — проверьте почту',
  'auth.otp.success': 'Вы вошли',
  'auth.otp.error.send': 'Не удалось отправить код',
  'auth.otp.error.format': 'Введите 6-значный код',
  'auth.otp.error.invalid': 'Код неверный или устарел. Проверьте его или отправьте новый.',

  'auth.social.or': 'или войдите через',
  'auth.social.error.samlNotConnected':
    'Аккаунт с этой почтой уже есть, и он не подключён ко входу вашей организации. Войдите привычным способом, а затем подключите вход организации в своём аккаунте.',
  'auth.social.error.emailConflict':
    'Аккаунт с этой почтой уже есть. Войдите привычным способом, а затем привяжите этот сервис в настройках аккаунта.',
  'auth.social.error.failed': 'Не удалось войти через соцсеть. Попробуйте ещё раз.',
  'auth.social.error.telegram': 'Не удалось войти через Telegram. Попробуйте ещё раз.',
  'auth.social.error.signupDisabled':
    'Сейчас новый аккаунт этим способом открыть нельзя. Если аккаунт у вас уже есть, войдите привычным способом.',
  'auth.social.error.signupLimited': 'Сейчас это сделать не получится. Попробуйте позже.',

  'consent.header': 'Доступ для приложения',
  'consent.title': 'Подтвердите вход',
  'consent.wantsAccess': 'запрашивает доступ к вашему аккаунту',
  'consent.user': 'Пользователь',
  'consent.switchAccount': 'Войти в другой аккаунт',
  'consent.permissions': 'Приложение сможет:',
  'consent.permissionsMore': 'Приложение просит больше. Оно также сможет:',
  'consent.alreadyAllowed': 'Вы уже разрешили:',
  'consent.wallet.title': 'Платить из вашего кошелька INITE',
  'consent.wallet.perPayment': 'До ${amount} за один платёж',
  'consent.wallet.daily': 'До ${amount} в день',
  'consent.wallet.monthly': 'До ${amount} в месяц',
  'consent.wallet.merchants': 'Только на сайтах: {sites}',
  'consent.wallet.anywhere': 'На любом сайте, который принимает USDC на Base',
  'consent.wallet.note': 'Платежи в USDC на Base. Вы подтверждаете это ключом доступа; изменить лимиты или отключить приложение можно в любой момент в аккаунте INITE ID.',
  'consent.unverified': 'Непроверенное приложение: INITE не проверял, кто им управляет',
  'consent.clientHost': 'Приложение опубликовано на {host}',
  'consent.sentTo': 'Вас отправят на {host}',
  'consent.loopbackOnly':
    'Это приложение получит доступ по локальному адресу на этом устройстве. Запросить его могла любая программа на устройстве: продолжайте, только если начали вход сами.',
  'consent.resourceFor': 'Доступ выдаётся для {resource}',
  'consent.allow': 'Разрешить',
  'consent.allowing': 'Разрешаем…',
  'consent.footer':
    'Нажимая «Разрешить», вы позволяете приложению использовать ваши данные на его условиях.',
  'consent.error.title': 'Ошибка авторизации',
  'consent.privacy': 'Политика конфиденциальности',
  'consent.terms': 'Условия использования',
  'consent.scope.openid': 'Подтверждать вашу личность',
  'consent.scope.profile': 'Видеть ваше имя и аватар',
  'consent.scope.email': 'Видеть ваш адрес почты',
  'consent.scope.admin': 'Административный доступ',
  'consent.scope.offline_access': 'Оставаться в системе без повторного входа',
  'consent.scope.brain:read': 'Искать и читать вашу память (brain)',
  'consent.scope.brain:write': 'Записывать факты в вашу память (brain)',
  'consent.scope.brain:admin': 'Управлять вашим пространством памяти (brain)',
  'consent.scope.brain:read_pii': 'Читать персональные данные в памяти',
  'consent.scope.mikefluff:purchase': 'Начинать покупку книг на mikefluff.com за вас (оплату вы подтверждаете сами)',
  'consent.scope.mikefluff:booking': 'Записывать вас на звонок с Майком Флаффом от вашего имени и с вашей почтой',
  'consent.scope.wallet:pay': 'Платить из вашего кошелька INITE в пределах лимитов ниже, с подтверждением passkey',
  'consent.scope.other': 'Использовать разрешение «{scope}»',
  'device.header': 'Вход с устройства',
  'device.title': 'Разрешить вход устройству или агенту',
  'device.prompt': 'Введите код, который показывает ваше устройство, командная строка или ИИ-агент.',
  'device.continue': 'Продолжить',
  'device.enterCode': 'Введите код с вашего устройства',
  'device.notFound': 'Код не найден или устарел',
  'device.approvalFailed': 'Не удалось подтвердить',
  'device.signIn.title': 'Войдите, чтобы продолжить',
  'device.signIn.body': 'Чтобы разрешить вход устройству, нужно войти в аккаунт.',
  'device.wants': 'хочет войти в ваш аккаунт',
  'device.permissions': 'Если разрешить, оно сможет:',
  'device.resource': 'Только для {resource}',
  'device.deny': 'Отклонить',
  'device.unverified': 'Непроверенное приложение: INITE не проверял, кто им управляет',
  'device.requestedFrom': 'Запрос пришёл с адреса {address}',
  'device.warning':
    'Подтверждайте, только если вы сами начали это только что на своём устройстве. Если ссылку или код вам кто-то прислал, после подтверждения он получит доступ к вашему аккаунту.',
  'device.confirm': 'Я начал это на своём устройстве, и код на нём — {code}',
  'device.approve': 'Разрешить',
  'device.approved.title': 'Вход разрешён',
  'device.approved.body': 'Вкладку можно закрыть. Устройство скоро завершит вход.',
  'device.denied.title': 'Вход отклонён',
  'device.denied.body': 'Вы отклонили запрос. Устройство не получит доступа.',

  'auth.password.title.login': 'Вход по паролю',
  'auth.password.title.register': 'Создать аккаунт',
  'auth.password.subtitle.login': 'Введите почту и пароль',
  'auth.password.subtitle.register': 'Регистрация по почте и паролю',
  'auth.password.cta.login': 'Войти',
  'auth.password.cta.register': 'Создать аккаунт',
  'auth.password.cta.loading.login': 'Входим…',
  'auth.password.cta.loading.register': 'Создаём аккаунт…',
  'auth.password.switch.toRegister': 'Нет аккаунта? Зарегистрироваться',
  'auth.password.switch.toLogin': 'Уже есть аккаунт? Войти',
  'auth.password.warning':
    'Вход по паролю оставлен для совместимости. Рекомендуем использовать Passkey — это безопаснее.',
  'auth.password.success.login': 'Вы вошли в систему',
  'auth.password.success.register': 'Аккаунт создан',
  'auth.password.error.breached':
    'Этот пароль засветился в {count} утечках. Выберите уникальный.',
  'auth.password.error.generic': 'Не удалось выполнить вход',
  'auth.challenge.label': 'Проверка, что вы человек',
  'auth.challenge.error.failed': 'Проверка не пройдена. Пройдите её и попробуйте ещё раз.',
  'auth.challenge.error.unavailable':
    'Сейчас не удалось выполнить проверку. Попробуйте через минуту.',
  'auth.challenge.error.widget': 'Проверку не удалось пройти.',
  'auth.challenge.retry': 'Повторить',
  'auth.password.error.fillFields': 'Заполните все поля',

  // Forgot / reset password
  'auth.password.forgot': 'Забыли пароль?',
  'auth.reset.request.title': 'Сброс пароля',
  'auth.reset.request.subtitle': 'Пришлём на почту ссылку, чтобы задать новый пароль.',
  'auth.reset.request.cta': 'Прислать ссылку',
  'auth.reset.request.sent': 'Если аккаунт с адресом {email} существует, ссылка уже в пути. Она действует 1 час.',
  'auth.reset.set.title': 'Новый пароль',
  'auth.reset.set.subtitle': 'Придумайте новый пароль для аккаунта.',
  'auth.reset.set.password': 'Новый пароль',
  'auth.reset.set.confirm': 'Повторите пароль',
  'auth.reset.set.mismatch': 'Пароли не совпадают',
  'auth.reset.set.cta': 'Сохранить и продолжить',
  'auth.reset.set.success': 'Пароль обновлён',
  'auth.reset.error.generic': 'Не удалось сбросить пароль. Возможно, ссылка устарела.',
  'auth.reset.backToLogin': 'Вернуться ко входу',

  'auth.magic.title': 'Вход по email',
  'auth.magic.subtitle': 'Пришлём magic-ссылку для входа',
  'auth.magic.cta.send': 'Отправить ссылку',
  'auth.magic.cta.sending': 'Отправляем…',
  'auth.magic.sent.title': 'Проверьте почту',
  'auth.magic.sent.subtitle': 'Мы отправили magic-ссылку на',
  'auth.magic.sent.expiry':
    'Ссылка действует 15 минут. Если письма нет — проверьте папку «Спам».',
  'auth.magic.sent.useDifferent': 'Использовать другую почту',
  'auth.magic.howItWorks.title': 'Как это работает',
  'auth.magic.howItWorks.1': 'Введите свой email',
  'auth.magic.howItWorks.2': 'Откройте письмо',
  'auth.magic.howItWorks.3': 'Перейдите по ссылке — и вы внутри',
  'auth.magic.howItWorks.4': 'Никаких паролей',
  'auth.magic.error.generic': 'Не удалось отправить ссылку',
  'auth.magic.success': 'Ссылка отправлена — проверьте почту',

  'auth.passkey.title.login': 'Вход через Passkey',
  'auth.passkey.title.register': 'Создать Passkey',
  'auth.passkey.subtitle.login': 'Отпечаток, лицо или аппаратный ключ',
  'auth.passkey.subtitle.register':
    'Создайте Passkey — вход без пароля',
  'auth.passkey.cta.authenticate': 'Войти',
  'auth.passkey.cta.authenticating': 'Проверяем…',
  'auth.passkey.cta.register': 'Создать Passkey',
  'auth.passkey.cta.registering': 'Создаём…',
  'auth.passkey.switch.toRegister': 'Нет Passkey? Создать',
  'auth.passkey.switch.toLogin': 'Уже есть Passkey? Войти',
  'auth.passkey.mostSecure': 'Самый безопасный способ',
  'auth.passkey.mostSecureHint':
    'Passkey устойчивы к фишингу и не требуют пароля.',

  'validation.email.required': 'Укажите email',
  'validation.email.invalid': 'Введите корректный email',
  'validation.email.tooLong': 'Слишком длинный email',
  'validation.password.required': 'Введите пароль',
  'validation.password.tooShort': 'Пароль должен быть от 8 символов',

  'error.network': 'Сетевая ошибка — попробуйте ещё раз',
  'error.rateLimit': 'Слишком много попыток. Подождите немного.',

  // ---------- Аккаунт ----------
  ...ruSignin,
  ...ruAccount,
  ...ruActivity,
  ...ruWallet,
  ...ruPages,
  ...ruReauth,
  ...ruSecondStep,
  ...ruMail,
  ...ruProblem,
}
