import type { Dict } from '../dictionary'

/** Páginas abertas pelos links dos e-mails e a resposta do cadastro. Merged into `pt` by ../pt.ts. */
export const ptMail: Partial<Dict> = {
  'mail.signup.sent.title': 'Confira seu e-mail',
  'mail.signup.sent.body':
    'Se {email} puder ser cadastrado, um link de confirmação está a caminho. Se o endereço já tiver uma conta, o e-mail avisa. Abra o link neste navegador para manter a senha que você acabou de escolher.',
  'mail.signup.sent.nothing': 'Nenhum e-mail depois de alguns minutos?',
  'mail.signup.sent.allow': 'Permitir e-mails para este endereço de novo e reenviar',
  'mail.signup.sent.allowHint':
    'Use se você já respondeu "não fui eu" a um e-mail nosso. Funciona uma vez por endereço.',
  'mail.signup.sent.allowed': 'Pronto. Se o endereço estava bloqueado, um novo e-mail está a caminho.',
  'mail.signup.sent.signIn': 'Ir para o login',
  'mail.verify.title': 'Confirme seu endereço de e-mail',
  'mail.verify.body': 'Pressione o botão para confirmar que este endereço é seu.',
  'mail.verify.cta': 'Confirmar este endereço',
  'mail.verify.loading': 'Confirmando…',
  'mail.verify.missing': 'Este link está incompleto. Abra-o de novo a partir do e-mail.',
  'mail.verify.done.title': 'Endereço confirmado',
  'mail.verify.done.kept': 'Seu endereço está confirmado. Volte à aba em que você se cadastrou e entre por lá, ou entre aqui.',
  'mail.verify.done.setPassword':
    'Seu endereço está confirmado. Este não é o navegador em que a conta foi criada, então, para sua segurança, a senha foi removida. Defina uma nova para continuar.',
  'mail.verify.done.changed': 'Seu endereço de e-mail foi alterado. Entre de novo para continuar.',
  'mail.verify.signIn': 'Entrar',
  'mail.verify.setPassword': 'Definir nova senha',
  'mail.verify.failed.title': 'Este link não funcionou',
  'mail.verify.failed.body': 'Ele pode ter expirado ou já ter sido usado. Entre para enviar um novo.',
  'mail.notMe.title': 'Não foi você?',
  'mail.notMe.body':
    'Alguém informou seu endereço de e-mail na INITE. Se não foi você, pressione o botão: removemos o que foi iniciado com seu endereço e não escrevemos mais para ele.',
  'mail.notMe.cta': 'Não fui eu',
  'mail.notMe.loading': 'Processando…',
  'mail.notMe.done.title': 'Pronto',
  'mail.notMe.done.body':
    'Não resta nada em seu endereço e não vamos mais escrever para ele. Se um dia quiser uma conta, inicie um cadastro e escolha "Permitir e-mails para este endereço de novo".',
  'mail.notMe.failed.title': 'Este link não é mais válido',
  'mail.notMe.failed.body': 'Ele já foi usado ou expirou. Pode ignorar o e-mail: nada acontece sem você.',
  'mail.notMe.missing': 'Este link está incompleto. Abra-o de novo a partir do e-mail.',
  // The step that adds an address to an account created without one (app/attach-email).
  'attach.title':
    'Adicione seu endereço de e-mail',
  'attach.body':
    'Esta conta ainda não tem endereço de e-mail. Adicione um e confirme para continuar: é por ele que você recupera a conta se perder o acesso à carteira ou ao Telegram.',
  'attach.email.label':
    'Endereço de e-mail',
  'attach.cta':
    'Enviar link de confirmação',
  'attach.cta.loading':
    'Enviando…',
  'attach.sent.title':
    'Confira sua caixa de entrada',
  'attach.sent.body':
    'Se {email} puder ser usado, um link para confirmá-lo está a caminho. Abra o link neste navegador. Se o endereço já tiver uma conta, o e-mail avisa: entre nessa conta.',
  'attach.sent.waiting':
    'Esta página continua sozinha assim que o endereço for confirmado.',
  'attach.sent.again':
    'Usar outro endereço ou enviar de novo',
  'attach.other.text':
    'Já tem uma conta com endereço de e-mail?',
  'attach.other.link':
    'Entre nela',
  'attach.error.refused':
    'Este endereço não pode ser usado. Tente outro.',
  'attach.error.later':
    'Muitas solicitações. Tente mais tarde.',
  'attach.error.failed':
    'Não foi possível enviar o link. Tente de novo.',
  'attach.challenge.required':
    'Conclua a verificação abaixo e entre com o Telegram de novo.',
  'mail.verify.done.attached':
    'Seu endereço foi confirmado e adicionado à sua conta.',
  'mail.verify.continue':
    'Continuar',
  'mail.verify.failed.attach':
    'Abra o link no navegador em que você entrou com a carteira ou o Telegram, enquanto ainda estiver conectado. Ele também pode ter expirado: entre e peça um novo.',
  'mail.verify.signInFirst.title':
    'Entre para concluir',
  'mail.verify.signInFirst.body':
    'Este link altera o endereço de e-mail de uma conta, por isso só funciona em um navegador conectado a essa conta. Entre nela e você voltará aqui para confirmar. O link continua válido.',
}
