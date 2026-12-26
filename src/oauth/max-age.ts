import { BadRequestException } from '@nestjs/common';
import { refusal } from '../common/problem/refusal';

/**
 * OIDC Core §3.1.2.1 `max_age`: the longest the relying party accepts since
 * the person last actively authenticated, in seconds. `0` asks for a sign-in
 * now, like `prompt=login`.
 */

/**
 * The parameter as it travels between the hops: a string. It arrives as a
 * query string, or as a JSON number in a request object or a pushed body.
 * Anything else (a repeated parameter parses as an array) is kept as a value
 * maxAgeSeconds refuses, so it is never read as "not sent".
 */
export function maxAgeParam(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'number') return String(raw);
  return typeof raw === 'string' ? raw.trim() : 'invalid';
}

/** The seconds a carried `max_age` states; `invalid_request` for anything but a non-negative integer. */
export function maxAgeSeconds(param: string | undefined): number | undefined {
  if (param === undefined) return undefined;
  if (!/^\d{1,9}$/.test(param)) {
    const description = 'max_age must be a non-negative integer number of seconds';
    const refused = new BadRequestException({
      error: 'invalid_request',
      error_description: description,
    });
    refused.message = description;
    throw refusal(refused, 'invalid_request');
  }
  return Number(param);
}
