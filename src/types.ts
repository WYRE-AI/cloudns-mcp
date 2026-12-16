/**
 * ClouDNS API credentials. Exactly one identity field is set:
 * auth-id (API user), or sub-auth-id / sub-auth-user (sub-user).
 * The upstream host is fixed; credentials never include a base URL.
 */
export interface CloudnsCredentials {
  authId?: string;
  subAuthId?: string;
  subAuthUser?: string;
  authPassword: string;
}

/** Caller-supplied arguments failed validation. Never reaches ClouDNS. */
export class ArgumentError extends Error {}

/** Credentials are missing or malformed. Messages never contain secrets. */
export class CredentialError extends Error {}

/** Any non-2xx, Failed status, oversized, malformed, or unreachable upstream response. */
export class CloudnsApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}
