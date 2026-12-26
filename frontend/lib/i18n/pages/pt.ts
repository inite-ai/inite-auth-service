import type { enPages } from './en'

export const ptPages: { readonly [K in keyof typeof enPages]: string } = {
  'device.enterAgain': 'Digite o código de novo para tentar outra vez.',
  'page.notFound.title': 'Página não encontrada',
  'page.notFound.body': 'O endereço pode estar digitado errado ou a página mudou de lugar.',
  'page.notFound.signIn': 'Ir para o login',
  'page.notFound.account': 'Abrir minha conta',
  'page.error.title': 'Esta página não carregou',
  'page.error.body': 'Algo falhou do nosso lado. Tente de novo; se continuar, escreva para {support}.',
  'page.error.retry': 'Tentar de novo',
  'page.error.reference': 'Referência para o suporte: {id}',
}
