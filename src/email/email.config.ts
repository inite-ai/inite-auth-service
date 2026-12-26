import type { MailTexts } from './i18n';

export interface EmailUser {
  name?: string;
  email: string;
}

export interface EmailApp {
  name: string;
  url: string;
  supportEmail: string;
  logoUrl?: string;
}

/** Nested, template-specific i18n strings — shape varies per template. */
export type EmailTranslations = Record<string, unknown>;

export interface EmailTemplateContext {
  user?: EmailUser;
  app: EmailApp;
  translations: EmailTranslations;
  resetUrl?: string;
  magicLink?: string;
  notMeUrl?: string;
  headerGradient?: string;
  headerIcon?: string;
}

export interface EmailTemplateConfig {
  templateName: string;
  getContext: (params: EmailTemplateParams) => EmailTemplateContext;
}

/** Union of the per-template context inputs accepted by getContext(). `t`: the texts of the recipient's language. */
export type EmailTemplateParams =
  | { t: MailTexts; user: EmailUser; app: EmailApp }
  | { t: MailTexts; user: EmailUser; resetUrl: string; app: EmailApp }
  | { t: MailTexts; user: EmailUser; magicLink: string; app: EmailApp }
  | { t: MailTexts; user: EmailUser; app: EmailApp; deviceInfo?: string };

/** The footer's notice, with the year the mail is sent in. */
export function copyright(t: MailTexts, now: Date = new Date()): string {
  return t.footer.rights(now.getUTCFullYear());
}

/** What every layout prints under the body, and the language the page declares. */
function frame(t: MailTexts) {
  return {
    lang: t.lang,
    footer: {
      copyright: copyright(t),
      questions: t.footer.questions,
      privacy: t.footer.privacy,
      terms: t.footer.terms,
      automated: t.footer.automated,
    },
  };
}

/**
 * The context of each Handlebars layout. A name is passed to the sentence as
 * it is: the layout prints the whole sentence escaped.
 */
export const EMAIL_TEMPLATES = {
  welcome: {
    templateName: 'welcome-layout',
    getContext: ({ t, ...params }: { t: MailTexts; user: EmailUser; app: EmailApp }) => ({
      user: params.user,
      app: params.app,
      translations: {
        title: t.welcome.title,
        greeting: t.welcome.greeting(params.user.name),
        message: t.welcome.message,
        features: {
          intro: t.welcome.intro,
          securityTitle: t.welcome.securityTitle,
          securityDesc: t.welcome.securityDesc,
          ecosystemTitle: t.welcome.ecosystemTitle,
          ecosystemDesc: t.welcome.ecosystemDesc,
          passkeyTitle: t.welcome.passkeyTitle,
          passkeyDesc: t.welcome.passkeyDesc,
        },
        cta: { button: t.welcome.button, text: t.welcome.cta },
        ...frame(t),
      },
      headerGradient: 'linear-gradient(135deg, #38a169 0%, #2f855a 100%)',
      headerIcon: '🎉',
    }),
  },
  passwordReset: {
    templateName: 'password-reset-layout',
    getContext: ({ t, ...params }: { t: MailTexts; user: EmailUser; resetUrl: string; app: EmailApp }) => ({
      user: params.user,
      resetUrl: params.resetUrl,
      app: params.app,
      translations: {
        title: t.passwordReset.title,
        greeting: t.passwordReset.greeting(params.user.name),
        instructions: t.passwordReset.instructions,
        button: t.passwordReset.button,
        expiry: t.passwordReset.expiry,
        security: t.passwordReset.security,
        ...frame(t),
      },
      headerGradient: 'linear-gradient(135deg, #e53e3e 0%, #c53030 100%)',
      headerIcon: '🔒',
    }),
  },
  magicLink: {
    templateName: 'magic-link-layout',
    getContext: ({
      t,
      ...params
    }: {
      t: MailTexts;
      user: EmailUser;
      magicLink: string;
      app: EmailApp;
      notMeUrl?: string;
    }) => ({
      user: params.user,
      magicLink: params.magicLink,
      notMeUrl: params.notMeUrl,
      app: params.app,
      translations: {
        title: t.magicLink.title,
        greeting: t.magicLink.greeting(params.user.name),
        message: t.magicLink.message,
        button: t.magicLink.button,
        expiry: t.magicLink.expiry,
        security: t.magicLink.security,
        notMeLead: t.notMe.lead,
        notMeLink: t.notMe.link,
        notMeTail: t.notMe.tail,
        ...frame(t),
      },
      headerGradient: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
      headerIcon: '🔗',
    }),
  },
  newDeviceLogin: {
    templateName: 'new-device-layout',
    getContext: ({ t, ...params }: { t: MailTexts; user: EmailUser; app: EmailApp; deviceInfo?: string }) => ({
      user: params.user,
      app: params.app,
      deviceInfo: params.deviceInfo || t.newDevice.unknownDevice,
      translations: {
        title: t.newDevice.title,
        message: t.newDevice.greeting(params.user.name),
        description: t.newDevice.description,
        deviceLabel: t.newDevice.deviceLabel,
        warning: t.newDevice.warning,
        ...frame(t),
      },
      headerGradient: 'linear-gradient(135deg, #d97706 0%, #b45309 100%)',
      headerIcon: '📱',
    }),
  },
};
