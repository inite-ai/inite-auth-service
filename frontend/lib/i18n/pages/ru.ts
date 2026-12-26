import type { enPages } from './en'

export const ruPages: { readonly [K in keyof typeof enPages]: string } = {
  'device.enterAgain': 'Введите код ещё раз, чтобы повторить.',
  'page.notFound.title': 'Страница не найдена',
  'page.notFound.body': 'Возможно, в адресе опечатка или страница переехала.',
  'page.notFound.signIn': 'Перейти ко входу',
  'page.notFound.account': 'Открыть мой аккаунт',
  'page.error.title': 'Страница не загрузилась',
  'page.error.body': 'Сбой на нашей стороне. Попробуйте ещё раз; если повторится, напишите на {support}.',
  'page.error.retry': 'Попробовать ещё раз',
  'page.error.reference': 'Номер для поддержки: {id}',
}
