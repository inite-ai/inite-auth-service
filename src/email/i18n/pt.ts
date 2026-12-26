import type { MailTexts } from './en';
import { utcParts } from './date-parts';

/**
 * Os e-mails em português do Brasil. Com «você», como nas páginas de login
 * (frontend/lib/i18n/pt.ts); passkey é «chave de acesso».
 */
const MONTHS = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
];

/** «4 de março de 2031 às 10:30 UTC». */
function dateTime(at: Date): string {
  const { day, month, year, time } = utcParts(at);
  return `${day} de ${MONTHS[month]} de ${year} às ${time} UTC`;
}

export const pt: MailTexts = {
  lang: 'pt',
  dateTime,
  hi: (name) => (name ? `Olá, ${name}!` : 'Olá!'),
  ifYou: 'Se foi você, não precisa fazer nada.',
  footer: {
    rights: (year) => `© ${year} INITE. Todos os direitos reservados.`,
    questions: 'Dúvidas? Fale com a gente: ',
    privacy: 'Política de Privacidade',
    terms: 'Termos de Serviço',
    automated: 'Esta é uma mensagem automática; não responda a este e-mail.',
  },
  notMe: {
    lead: 'Não foi você?',
    link: 'Não fui eu',
    tail: ': removemos o que foi iniciado com este endereço e não escrevemos mais para ele.',
  },
  welcome: {
    subject: '[INITE] Boas-vindas: sua conta foi criada',
    title: 'Boas-vindas à INITE',
    greeting: (name) => (name ? `Olá, ${name}!` : 'Olá!'),
    message: 'Boas-vindas à INITE! Sua identidade descentralizada está pronta.',
    intro: 'Com a INITE, você pode:',
    securityTitle: 'Identidade segura',
    securityDesc: 'Sua identidade é protegida por tecnologia descentralizada',
    ecosystemTitle: 'Acesso ao ecossistema',
    ecosystemDesc: 'Acesse todos os serviços da INITE com um único login',
    passkeyTitle: 'Acesso sem senha',
    passkeyDesc: 'Configure chaves de acesso para entrar com segurança e sem senha',
    button: 'Começar',
    cta: 'Comece a explorar o ecossistema da INITE',
  },
  passwordReset: {
    subject: '[INITE] Redefina sua senha',
    title: 'Redefina sua senha',
    greeting: (name) => (name ? `Olá, ${name}!` : 'Olá!'),
    instructions: 'Você pediu para redefinir sua senha. Clique no botão abaixo para criar uma nova:',
    button: 'Redefinir senha',
    expiry: 'Este link expira em 1 hora.',
    security: 'Se você não pediu isso, ignore este e-mail ou fale com o suporte se tiver alguma dúvida.',
  },
  magicLink: {
    subject: '[INITE] Seu link de acesso',
    title: 'Entrar na INITE',
    greeting: (name) => (name ? `Olá, ${name}!` : 'Olá!'),
    message: 'Clique no botão abaixo para entrar na sua conta INITE:',
    button: 'Entrar',
    expiry: 'Este link expira em 15 minutos.',
    security: 'Se você não pediu isso, ignore este e-mail ou fale com o suporte se tiver alguma dúvida.',
  },
  newDevice: {
    subject: '[INITE] Acesso de um novo dispositivo',
    title: 'Acesso de um novo dispositivo',
    greeting: (name) => (name ? `Olá, ${name}!` : 'Olá!'),
    description: 'Detectamos um acesso à sua conta INITE de um dispositivo ou navegador que você ainda não tinha usado.',
    deviceLabel: 'Dispositivo:',
    unknownDevice: 'novo dispositivo ou navegador',
    warning: 'Se não foi você, recomendamos alterar sua senha nas configurações de segurança.',
  },
  otp: {
    subject: (code) => `[INITE] Seu código de verificação: ${code}`,
    lead: 'Use este código para continuar entrando na INITE:',
    expiry: (minutes) =>
      `Este código expira em ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}. Se você não o pediu, pode ignorar este e-mail: talvez alguém tenha digitado o endereço errado.`,
  },
  verification: {
    subject: '[INITE] Verifique seu e-mail',
    title: 'Verifique seu e-mail',
    lead: 'Alguém informou este endereço para criar uma conta INITE. Se foi você, confirme:',
    button: 'Verificar e-mail',
    copy: 'Ou copie este link:',
    expiry: 'Este link expira em 24 horas.',
    ignore: 'Se você não pediu isso, pode ignorar este e-mail: sem o link, o endereço não é confirmado.',
  },
  emailChangeVerification: {
    subject: '[INITE] Confirme seu novo e-mail',
    title: 'Confirme a alteração de e-mail',
    lead: 'Foi pedida a alteração do e-mail de uma conta INITE para este endereço.',
    confirm: 'Se foi você, confirme a alteração:',
    button: 'Confirmar alteração de e-mail',
    copy: 'Ou copie este link:',
    where:
      'O link só conclui a alteração em um navegador conectado a essa conta. Aberto em outro lugar, ele pede primeiro que você entre na conta.',
    expiry: 'Este link expira em 24 horas.',
    ignore:
      'Se você não pediu essa alteração, pode ignorar este e-mail: nada muda enquanto o link não for confirmado a partir dessa conta.',
  },
  alreadyRegistered: {
    subject: '[INITE] Você já tem uma conta',
    title: 'Você já tem uma conta',
    lead: 'Alguém tentou criar uma conta INITE com este endereço. Ele já tem uma, então nada foi criado e nada mudou.',
    ifYou: (login, reset) =>
      `Se foi você, <a href="${login}">entre</a> ou <a href="${reset}">redefina sua senha</a>, caso tenha esquecido.`,
    ifNot: 'Se não foi você, não precisa fazer nada.',
  },
  passkeyChanged: {
    subject: (added) => (added ? '[INITE] Uma chave de acesso foi adicionada' : '[INITE] Uma chave de acesso foi removida'),
    title: (added) => (added ? 'Chave de acesso adicionada' : 'Chave de acesso removida'),
    body: (added) =>
      added
        ? 'Uma chave de acesso acabou de ser adicionada à sua conta INITE.'
        : 'Uma chave de acesso acabou de ser removida da sua conta INITE.',
    ifNot: (account) =>
      `<strong>Se não foi você</strong>, revise as chaves de acesso e as sessões da sua conta em ${account} e altere sua senha.`,
  },
  passwordChanged: {
    subject: '[INITE] Sua senha foi alterada',
    title: 'Senha alterada',
    body: 'A senha da sua conta INITE acabou de ser alterada.',
    ifNot: '<strong>Se não foi você</strong>, sua conta pode estar comprometida. Redefina sua senha imediatamente:',
    button: 'Redefinir senha',
    orOpen: (link) => `Ou abra ${link}.`,
  },
  failedLogins: {
    subject: '[INITE] Várias tentativas de login sem sucesso',
    title: 'Tentativas de login sem sucesso',
    body: (count) =>
      `Detectamos <strong>${count} ${count === 1 ? 'tentativa de login sem sucesso' : 'tentativas de login sem sucesso'}</strong> na sua conta INITE nos últimos minutos.`,
    ifYou: (reset) => `Se foi você, tente <a href="${reset}">redefinir a senha</a>.`,
    ifNot: '<strong>Se não foi você</strong>, alguém está tentando acessar sua conta. Recomendamos:',
    tips: [
      'Trocar sua senha por uma que você não use em outro lugar',
      'Ativar a verificação em duas etapas nas configurações de segurança da conta',
      'Adicionar uma chave de acesso: esse login resiste a phishing',
    ],
    review: 'Revisar a segurança da sua conta',
  },
  accountLocked: {
    subject: '[INITE] Sua conta foi bloqueada temporariamente',
    title: 'Conta bloqueada',
    body: (until) =>
      `Sua conta INITE foi bloqueada temporariamente por excesso de tentativas de login sem sucesso. O bloqueio termina sozinho em <strong>${until}</strong>.`,
    forgot: 'Se você esqueceu a senha, redefina agora para voltar a entrar:',
    button: 'Redefinir senha',
    ifNot:
      '<strong>Se você não tentou entrar</strong>, outra pessoa está tentando acessar sua conta. Redefina sua senha por precaução.',
  },
  consent: {
    subject: (client) => `[INITE] Você autorizou ${client}`,
    anApplication: 'um aplicativo',
    title: 'Aplicativo autorizado',
    body: (client) =>
      `Você acabou de autorizar <strong>${client}</strong> a acessar sua conta INITE com estas permissões:`,
    noScopes: '(nenhuma permissão solicitada)',
    revoke: (account) =>
      `Você pode revogar esse acesso quando quiser nas <a href="${account}">configurações de segurança da conta</a>.`,
    ifNot: 'Se você não autorizou este aplicativo, entre na conta e revogue o acesso imediatamente; depois altere sua senha.',
  },
  emailChangeNotice: {
    subject: (done) => (done ? '[INITE] Seu e-mail foi alterado' : '[INITE] Foi pedida uma alteração de e-mail'),
    title: (done) => (done ? 'E-mail alterado' : 'Alteração de e-mail solicitada'),
    body: (done, to) =>
      done
        ? `O e-mail da sua conta INITE agora é <strong>${to}</strong>. Você foi desconectado em todos os dispositivos.`
        : `Foi pedida a alteração do e-mail da sua conta INITE para <strong>${to}</strong>. Ela passa a valer quando for confirmada pelo novo endereço.`,
    ifNot: (done, account) =>
      done
        ? '<strong>Se não foi você</strong>, fale com o suporte agora.'
        : `<strong>Se não foi você</strong>, entre em ${account}, cancele a alteração e altere sua senha.`,
  },
};
