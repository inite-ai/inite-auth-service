import type { SettingDef } from './settings.registry';

const GROUP = 'Sign-up protection';

/** Mailbox providers anybody can open a mailbox at: a domain here says nothing about who signs up. */
const SHARED_MAIL_DOMAINS = [
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'yahoo.com',
  'ymail.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'yandex.ru',
  'yandex.com',
  'ya.ru',
  'mail.ru',
  'bk.ru',
  'inbox.ru',
  'list.ru',
  'rambler.ru',
  'gmx.com',
  'gmx.de',
  'gmx.net',
  'web.de',
  't-online.de',
  'fastmail.com',
  'hey.com',
  'aol.com',
  'zoho.com',
  'tutanota.com',
  'tuta.com',
  'qq.com',
  '163.com',
  'naver.com',
].join(',');

/** Mail hosts that carry the mail of many unrelated domains, by the registrable part of the MX host. */
const SHARED_MX_HOSTS = [
  'google.com',
  'googlemail.com',
  'outlook.com',
  'office365.us',
  'amazonaws.com',
  'zoho.com',
  'zoho.eu',
  'zoho.in',
  'yandex.ru',
  'yandex.net',
  'mail.ru',
  'messagingengine.com',
  'icloud.com',
  'protonmail.ch',
  'mailgun.org',
  'sendgrid.net',
  'mimecast.com',
  'pphosted.com',
  'ppe-hosted.com',
  'barracudanetworks.com',
  'secureserver.net',
  'registrar-servers.com',
  'privateemail.com',
  'ovh.net',
  'gandi.net',
  'mailbox.org',
  'migadu.com',
  'forwardemail.net',
  'improvmx.com',
  'cloudflare.net',
  'titan.email',
  'hostinger.com',
  'ionos.com',
  'kundenserver.de',
  'one.com',
  'rackspace.com',
  'emailsrvr.com',
  'tutanota.de',
  'yahoodns.net',
  'qq.com',
].join(',');

/** The per-domain and per-mail-host part of the Sign-up protection group (settings.registry.ts). */
export const SIGNUP_QUOTA_SETTINGS: readonly SettingDef[] = [
  {
    key: 'SIGNUP_PENDING_PER_DOMAIN_LIMIT',
    type: 'text',
    group: GROUP,
    label: 'Unverified sign-ups kept per e-mail domain',
    description:
      'How many password sign-ups that nobody has verified yet may wait at one e-mail domain ' +
      '(its registrable part). A further sign-up there is never refused for this: the oldest ' +
      'waiting one, if it has nothing on it, is removed and its link stops working. Domains in ' +
      'SIGNUP_SHARED_MAIL_DOMAINS are not counted. A whole number; 0 turns it off.',
    default: '1',
  },
  {
    key: 'SIGNUP_VERIFIED_PER_DOMAIN_DAILY_LIMIT',
    type: 'text',
    group: GROUP,
    label: 'New verified accounts per e-mail domain, per day',
    description:
      'How many new accounts may have their address proven in 24 hours at one e-mail domain ' +
      '(its registrable part), by link, code or reset. Past it the proof is answered 429 and can ' +
      'be repeated later; nothing is used up. Not counted: domains in SIGNUP_SHARED_MAIL_DOMAINS, ' +
      'an address with a pending organisation invitation, an account that is already a member of ' +
      'an organisation, and a sign-in provider that vouches for the address. ' +
      'A whole number; 0 turns it off.',
    default: '5',
  },
  {
    key: 'SIGNUP_VERIFIED_PER_MX_DAILY_LIMIT',
    type: 'text',
    group: GROUP,
    label: 'New verified accounts per mail host, per day',
    description:
      'The same count, kept per mail host: the registrable part of the lowest-preference MX ' +
      'record of the address\'s domain, so many domains served by one host count together. ' +
      'Hosts in SIGNUP_SHARED_MX_HOSTS are not counted. A whole number; 0 turns it off.',
    default: '5',
  },
  {
    key: 'SIGNUP_SHARED_MAIL_DOMAINS',
    type: 'csv',
    group: GROUP,
    label: 'Shared mailbox providers',
    description:
      'E-mail domains where anybody can open a mailbox. They are exempt from the per-domain ' +
      'and per-mail-host sign-up limits. Subdomains match. The value replaces the default as a whole.',
    default: SHARED_MAIL_DOMAINS,
  },
  {
    key: 'SIGNUP_SHARED_MX_HOSTS',
    type: 'csv',
    group: GROUP,
    label: 'Shared mail hosts',
    description:
      'Mail hosts that carry the mail of many unrelated domains (hosted mail platforms), by the ' +
      'registrable part of the MX host. Exempt from the per-mail-host sign-up limit. ' +
      'The value replaces the default as a whole.',
    default: SHARED_MX_HOSTS,
  },
  {
    key: 'SIGNUP_MAIL_DOMAIN_LOOKUP_ENABLED',
    type: 'flag',
    group: GROUP,
    label: 'Look up the mail host of a sign-up domain',
    description:
      'A DNS lookup (short timeout, cached) of where the mail of a sign-up address goes. A domain ' +
      'with no MX and no address record cannot receive the verification mail and is refused at ' +
      'sign-up; a lookup that does not answer in time lets the sign-up through. ' +
      'Off = no lookup is made: no such refusal, and no per-mail-host limit.',
    default: 'true',
  },
];
