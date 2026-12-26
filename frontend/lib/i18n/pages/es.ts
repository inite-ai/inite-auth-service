import type { enPages } from './en'

export const esPages: { readonly [K in keyof typeof enPages]: string } = {
  'device.enterAgain': 'Introduce el código de nuevo para reintentar.',
  'page.notFound.title': 'Página no encontrada',
  'page.notFound.body': 'Puede que la dirección esté mal escrita o que la página se haya movido.',
  'page.notFound.signIn': 'Ir a iniciar sesión',
  'page.notFound.account': 'Abrir mi cuenta',
  'page.error.title': 'Esta página no se cargó',
  'page.error.body': 'Algo falló de nuestro lado. Inténtalo de nuevo; si se repite, escribe a {support}.',
  'page.error.retry': 'Intentar de nuevo',
  'page.error.reference': 'Referencia para soporte: {id}',
}
