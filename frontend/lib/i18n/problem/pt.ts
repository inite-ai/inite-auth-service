import type { enProblem } from './en'

export const ptProblem: { readonly [K in keyof typeof enProblem]: string } = {
  'problem.validation_failed': 'Alguns campos não foram preenchidos corretamente. Confira e tente de novo.',
  'problem.validation_failed.fields': 'Confira e corrija: {fields}.',
  'problem.invalid_request': 'O pedido não foi aceito. Confira o que você digitou e tente de novo.',
  'problem.invalid_code': 'Este código ou link está errado, expirou ou já foi usado. Peça um novo.',
  'problem.proof_failed': 'A confirmação do seu dispositivo não foi aceita ou chegou tarde demais. Comece de novo.',
  'problem.password_breached': 'Esta senha aparece em {count} vazamentos de dados conhecidos. Escolha outra.',
  'problem.password_breached.unknown': 'Esta senha aparece em vazamentos de dados conhecidos. Escolha outra.',
  'problem.blocked_domain': 'Este endereço de e-mail não pode ser usado aqui. Use outro endereço.',
  'problem.email_unverified':
    'Este endereço de e-mail ainda não foi confirmado. Abra o link da mensagem que enviamos ou cadastre-se de novo para receber outro.',
  'problem.bad_credentials': 'E-mail ou senha incorretos. Confira e tente de novo, ou redefina a senha.',
  'problem.unauthenticated': 'Sua sessão terminou. Entre de novo.',
  'problem.insufficient_user_authentication': 'Isto exige um login recente. Entre de novo e repita a ação.',
  'problem.forbidden': 'Você não tem acesso a isto. Se deveria ter, fale com o administrador.',
  'problem.insufficient_scope': 'Este login não tem permissão para isso. Entre de novo e tente outra vez.',
  'problem.account_disabled': 'Esta conta está desativada. Escreva para {support} para recuperar o acesso.',
  'problem.challenge_failed': 'A verificação de que você é uma pessoa não foi concluída. Conclua e tente de novo.',
  'problem.passkey_step_up_required': 'Confirme com sua chave de acesso para continuar.',
  'problem.signup_disabled':
    'Não é possível criar contas novas desta forma. Entre em uma conta existente ou escolha outra forma de cadastro.',
  'problem.not_found': 'Não encontrado: talvez já tenha sido removido. Atualize a página.',
  'problem.method_not_allowed': 'Esta ação não está disponível aqui.',
  'problem.conflict': 'Isto conflita com o que já está salvo. Atualize a página e tente de novo.',
  'problem.gone': 'Isto não está mais disponível.',
  'problem.payload_too_large': 'É muita coisa para enviar de uma vez. Reduza e tente de novo.',
  'problem.unsupported_media_type': 'A página enviou algo que o servidor não aceita. Atualize a página e tente de novo.',
  'problem.unprocessable': 'Não foi possível executar como informado. Confira o que você digitou e tente de novo.',
  'problem.rate_limited': 'Tentativas demais. Espere um minuto e tente de novo.',
  'problem.rate_limited.when': 'Tentativas demais. Tente de novo {when}.',
  'problem.signup_limited':
    'Novos cadastros estão pausados por um momento. Tente mais tarde ou entre, se você já tem uma conta.',
  'problem.internal': 'Algo falhou do nosso lado. Tente de novo em instantes; se continuar, escreva para {support}.',
  'problem.bad_gateway': 'O serviço não está respondendo agora. Tente de novo em instantes.',
  'problem.challenge_unavailable': 'Não é possível validar agora a verificação de que você é uma pessoa. Tente de novo em instantes.',
  'problem.unavailable': 'O serviço não está disponível agora. Tente de novo em instantes.',
  'problem.timeout': 'O serviço demorou demais para responder. Tente de novo em instantes.',
  'problem.unknown': 'Não deu certo (código: {code}). Tente de novo; se continuar, escreva para {support}.',

  'problem.detail.codeAttempts': 'Códigos errados demais. Peça um novo código.',
  'problem.detail.password': 'A senha não está correta. Tente de novo.',
  'problem.detail.passwordRules': 'A senha precisa de pelo menos 8 caracteres, uma letra maiúscula e um dígito.',
  'problem.detail.emailTaken': 'Esse endereço já pertence a outra conta. Use outro.',
  'problem.detail.lastWayIn':
    'Esta é a única forma de entrar na conta. Adicione primeiro um e-mail, uma senha ou uma chave de acesso e depois remova.',
  'problem.second_factor_required':
    'Esta conta entra com uma segunda etapa, e esta forma de entrar não consegue pedi-la. Entre com sua senha ou uma chave de acesso na página de login.',
  'problem.detail.secondStepGone':
    'Este login não está mais aguardando um código. Entre de novo.',
  'problem.detail.totpNotSetUp':
    'A verificação em duas etapas não está configurada nesta conta.',
  'problem.detail.totp': 'O código não está correto. Abra o app autenticador e digite o código atual.',
  'problem.detail.walletTaken': 'Esta carteira já está vinculada a outra conta.',
  'problem.detail.passkeyTaken': 'Esta chave de acesso já está registrada.',
  'problem.detail.passkeyOnlyWay':
    'Esta chave de acesso é a única forma de entrar na conta. Adicione antes um e-mail, uma senha ou outra chave de acesso.',
  'problem.detail.passkeyExpired': 'O pedido de chave de acesso expirou ou já foi usado. Tente de novo.',
  'problem.detail.passkeyUnverified': 'Não foi possível verificar a chave de acesso. Tente de novo ou entre de outra forma.',
  'problem.detail.passkeyNotSaved': 'Não foi possível salvar a chave de acesso. Tente de novo.',
  'problem.detail.sameBrowser': 'Abra este link no navegador em que você está conectado à conta.',
  'problem.detail.deviceCode': 'O código não foi encontrado ou expirou. Confira o código ou comece de novo no dispositivo.',
  'problem.detail.passkeyUnknown':
    'Esta chave de acesso não está registrada para entrar aqui. Entre com um código por e-mail e depois adicione uma chave de acesso nas configurações da conta.',
  'problem.detail.passkeyCounter':
    'Esta chave de acesso foi recusada: o contador de usos voltou atrás, o que acontece quando uma cópia do autenticador está em uso. Entre de outra forma e remova-a.',

  'problem.field.email': 'endereço de e-mail',
  'problem.field.password': 'senha',
  'problem.field.name': 'nome',
  'problem.field.code': 'código',

  'passkey.closed.signin':
    'Nenhuma chave de acesso foi usada: a janela foi fechada ou expirou, ou este dispositivo não tem chave de acesso para este site. Tente de novo ou entre com um código por e-mail.',
  'passkey.closed.create': 'A chave de acesso não foi criada: a janela foi fechada ou expirou. Tente de novo.',
  'passkey.closed.confirm': 'Não confirmado: a janela foi fechada ou expirou. Tente de novo.',
  'passkey.failed.signin': 'Não foi possível entrar com a chave de acesso. Tente de novo ou entre de outra forma.',
  'passkey.failed.create': 'A chave de acesso não foi criada. Tente de novo.',
  'passkey.failed.confirm': 'Não foi possível confirmar com a chave de acesso. Tente de novo.',
  'passkey.exists': 'Este dispositivo já tem uma chave de acesso para esta conta.',
  'passkey.insecureAddress': 'Chaves de acesso não podem ser usadas neste endereço.',
  'passkey.deviceUnsupported':
    'Este dispositivo não consegue criar o tipo de chave de acesso que este site exige (protegida por bloqueio de tela, PIN ou biometria).',
  'passkey.browserUnsupported': 'Este navegador não é compatível com chaves de acesso.',

  'stepUp.title': 'Confirme que é você',
  'stepUp.subtitle': 'Enviamos por e-mail um código de segurança de 6 dígitos. Digite-o para continuar.',
  'stepUp.field': 'Código de 6 dígitos',
  'stepUp.cta': 'Verificar e continuar',
  'stepUp.cta.loading': 'Verificando…',
  'stepUp.resend': 'Enviar o código de novo',
  'stepUp.resend.loading': 'Enviando…',
  'stepUp.sent': 'Código enviado. Confira seu e-mail.',
  'stepUp.sendFailed': 'Não foi possível enviar o código. Verifique a conexão e tente de novo.',
  'stepUp.enterCode': 'Digite o código de 6 dígitos',
  'stepUp.verified': 'Confirmado',
  'stepUp.invalid': 'O código está errado ou expirou. Peça um novo.',
  'consent.error.generic': 'Não foi possível concluir o login neste aplicativo.',
  'consent.error.nothingGranted':
    'Nada foi compartilhado com o aplicativo. Tente de novo ou volte ao aplicativo e comece outra vez.',
  'consent.error.retry': 'Tentar de novo',
}
