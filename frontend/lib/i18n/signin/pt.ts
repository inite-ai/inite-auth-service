import type { enSignin } from './en'

export const ptSignin: { readonly [K in keyof typeof enSignin]: string } = {
  'common.language': 'Idioma',
  'form.password.show': 'Mostrar senha',
  'form.password.hide': 'Ocultar senha',
  'form.name.placeholder': 'Seu nome',
  'validation.password.rule': 'Pelo menos 8 caracteres.',
  'auth.resend.code': 'Enviar um novo código',
  'auth.resend.link': 'Enviar o link de novo',
  'auth.resend.wait': 'Enviar de novo em {seconds} s',
  'auth.resend.sent': 'Enviado de novo. Confira seu e-mail.',
  'auth.passkey.title.create': 'Criar uma chave de acesso',
  'auth.passkey.subtitle.create':
    'Confirme seu e-mail com um código e depois salve uma chave de acesso neste dispositivo',
  'auth.passkey.cta.signin': 'Entrar com uma chave de acesso',
  'auth.passkey.hint.login':
    'Seu navegador oferece as chaves de acesso salvas para este site. Não há nenhuma neste dispositivo? Entre com um código por e-mail e adicione uma nas configurações da conta.',
  'auth.passkey.code.sent':
    'Enviamos um código de 6 dígitos para {email}. Digite-o e depois confirme a chave de acesso no seu dispositivo.',
  'auth.passkey.cta.confirm': 'Confirmar e criar a chave de acesso',
  'auth.passkey.cta.creating': 'Criando sua chave de acesso…',
  'auth.passkey.failed.body':
    'Você entrou, mas a chave de acesso não foi criada. Tente de novo ou continue e adicione uma depois nas configurações da conta.',
  'auth.passkey.skip': 'Continuar sem chave de acesso',
  'auth.passkey.success.signin': 'Login concluído',
  'auth.passkey.success.added': 'Chave de acesso adicionada',
  'auth.passkey.safariHint': 'No Safari e no iOS, escolha “Este dispositivo” para usar Touch ID ou Face ID.',
  'auth.wallet.title': 'Entre com sua carteira',
  'auth.wallet.subtitle':
    'Conecte sua carteira Web3 e assine uma mensagem. Sem senha, sem transação e sem taxa.',
  'auth.wallet.cta': 'Conectar a carteira e assinar',
  'auth.wallet.waiting': 'Aguardando a carteira…',
  'auth.wallet.which': 'Qual carteira?',
  'auth.wallet.none.title': 'Nenhuma carteira Ethereum encontrada',
  'auth.wallet.none.body':
    'Este navegador não tem uma carteira Web3 (como a MetaMask). Instale uma e recarregue a página, ou abra esta página no navegador do app da sua carteira.',
  'auth.wallet.none.other': 'Você também pode voltar e entrar com um código por e-mail ou uma chave de acesso.',
  'auth.wallet.rejected':
    'O pedido foi recusado na carteira, então nada foi assinado. Pressione o botão para tentar de novo.',
  'auth.wallet.failed':
    'A carteira não concluiu o login. Desbloqueie-a e tente de novo, ou entre de outra forma.',
  'auth.magic.land.body': 'Confirme para concluir o login com o link do seu e-mail.',
  'auth.magic.land.verifying': 'Verificando o link…',
  'auth.magic.land.verifyingBody': 'Isso leva um instante.',
  'auth.magic.land.created': 'Conta criada',
  'auth.magic.land.signedIn': 'Login concluído',
  'auth.magic.land.redirecting': 'Levando você para sua conta…',
  'auth.magic.land.passkeyHint':
    'Você pode adicionar uma chave de acesso nas configurações da conta para entrar mais rápido.',
  'auth.magic.land.failed': 'Este link não funcionou',
  'auth.magic.land.failedNext':
    'Um link de login funciona uma vez e por 15 minutos. Peça um novo na página de login.',
  'auth.magic.land.missing': 'O link está incompleto. Abra-o de novo a partir do e-mail.',
  'auth.magic.land.newLink': 'Obter um novo link',
  'auth.reset.error.link': 'Este link de redefinição expirou ou já foi usado. Peça um novo.',
  'auth.reset.requestNew': 'Pedir um novo link',
}
