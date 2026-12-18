import type { EncryptedBlob } from './integration-crypto';

// Third-party integration connection hub (issue #217) — shared data model
// and provider registry every specific integration (Google Calendar, Gmail,
// Google Contacts, Calendly, and whatever is added later) plugs into,
// instead of each one inventing its own credential-storage design.

export type IntegrationProvider =
  | 'google_calendar'
  | 'gmail'
  | 'google_contacts'
  | 'outlook'
  | 'calendly'
  | 'apollo'
  | 'pipedrive'
  | 'whatsapp_business';
export type OAuthIntegrationProvider = 'google_calendar' | 'gmail' | 'google_contacts' | 'outlook';
export type MailboxIntegrationProvider = 'gmail' | 'outlook';
export type IntegrationAuthMethod = 'oauth2' | 'api_key';
export type IntegrationStatus = 'active' | 'expired' | 'revoked' | 'error';

export type IntegrationConnection = {
  id: string;
  brand: string;
  tenantId: string;
  provider: IntegrationProvider;
  authMethod: IntegrationAuthMethod;
  // Modelled as one encrypted JSON blob (oauth2: {accessToken, refreshToken};
  // api_key: {apiKey}) rather than separate accessTokenEncrypted/
  // refreshTokenEncrypted/tokenIv fields, so one collection/shape serves
  // both auth methods without provider-specific optional-field sprawl.
  encryptedCredentials: EncryptedBlob;
  providerAccountLabel?: string; // display only, never used for auth decisions
  scopes?: string[]; // oauth2 only
  accessTokenExpiresAt?: string; // oauth2 only, ISO
  connectedBy: string; // ssoUserId of the admin who performed the connect
  connectedAt: string; // ISO
  lastVerifiedAt?: string; // ISO, set by connect and by the Test action
  status: IntegrationStatus;
  lastSyncError?: string;
  updatedAt: string;
  revokedAt?: string | null;
  // User-level connection extension (issue #247)
  userId?: string; // ssoUserId of the user who owns this connection (omitted for brand-level)
  userEmail?: string; // authenticated Google account email
  isDefault?: boolean; // primary/default connection for this provider (issue 252)
  // Signature synchronization extension (issue #241 / #357)
  signatureHtml?: string;
  signatureText?: string;
  signatureSyncedAt?: string;
  sendAsAliases?: string[];
  sendAsSignatures?: Record<
    string,
    {
      email: string;
      displayName?: string;
      signatureHtml: string;
      signatureText: string;
      isPrimary?: boolean;
      isDefault?: boolean;
    }
  >;
};

export const OAUTH_PROVIDERS: IntegrationProvider[] = ['google_calendar', 'gmail', 'google_contacts', 'outlook'];
export const MAILBOX_PROVIDERS: MailboxIntegrationProvider[] = ['gmail', 'outlook'];
export const API_KEY_PROVIDERS: IntegrationProvider[] = ['calendly', 'apollo', 'pipedrive', 'whatsapp_business'];
export const ALL_PROVIDERS: IntegrationProvider[] = [...OAUTH_PROVIDERS, ...API_KEY_PROVIDERS];

export function isMailboxProvider(value: unknown): value is MailboxIntegrationProvider {
  return value === 'gmail' || value === 'outlook';
}

export function isKnownProvider(value: unknown): value is IntegrationProvider {
  return typeof value === 'string' && (ALL_PROVIDERS as string[]).includes(value);
}

export function isOAuthProvider(provider: IntegrationProvider): boolean {
  return (OAUTH_PROVIDERS as string[]).includes(provider);
}

export function authMethodForProvider(provider: IntegrationProvider): IntegrationAuthMethod {
  return isOAuthProvider(provider) ? 'oauth2' : 'api_key';
}

type OAuthProviderConfig = {
  authorizeUrl: string;
  tokenUrl: string;
  revokeUrl?: string;
  tokenInfoUrl: string;
  tokenInfoAuthStyle?: 'query' | 'bearer';
  scopes: string[];
};

type ApiKeyProviderConfig = {
  verifyUrl: string;
  authHeaderStyle?: 'bearer' | 'x-api-key' | 'x-api-token';
};

// Endpoints verified against each provider's real, published OAuth2/REST
// documentation (Google's documented endpoints; Calendly's real, live
// OpenAPI spec) rather than assumed, per CLAUDE.md Rule 5. Google's family
// shares one client registration (GOOGLE_OAUTH_CLIENT_ID/_SECRET/_REDIRECT_URI,
// one env var set for the whole app, not per-provider) and one token/revoke
// endpoint — only the requested scopes differ per provider.
const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
// tokeninfo (not the Bearer-header userinfo endpoint) is used for the Test
// action deliberately: it validates the token itself against ANY scope,
// where userinfo requires openid/profile/email scope this app deliberately
// never requests (least-privilege, issue #217 §17) and would 403 a
// perfectly valid calendar-only token.
const GOOGLE_TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo';
const MICROSOFT_AUTHORIZE_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
const MICROSOFT_TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const MICROSOFT_GRAPH_ME_URL = 'https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName';

export const OAUTH_PROVIDER_CONFIG: Record<OAuthIntegrationProvider, OAuthProviderConfig> = {
  google_calendar: {
    authorizeUrl: GOOGLE_AUTHORIZE_URL,
    tokenUrl: GOOGLE_TOKEN_URL,
    revokeUrl: GOOGLE_REVOKE_URL,
    tokenInfoUrl: GOOGLE_TOKENINFO_URL,
    tokenInfoAuthStyle: 'query',
    scopes: ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.freebusy', 'https://www.googleapis.com/auth/userinfo.email'],
  },
  gmail: {
    authorizeUrl: GOOGLE_AUTHORIZE_URL,
    tokenUrl: GOOGLE_TOKEN_URL,
    revokeUrl: GOOGLE_REVOKE_URL,
    tokenInfoUrl: GOOGLE_TOKENINFO_URL,
    tokenInfoAuthStyle: 'query',
    scopes: [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.send',
      'https://www.googleapis.com/auth/gmail.compose',
      'https://www.googleapis.com/auth/userinfo.email',
    ],
  },
  google_contacts: {
    authorizeUrl: GOOGLE_AUTHORIZE_URL,
    tokenUrl: GOOGLE_TOKEN_URL,
    revokeUrl: GOOGLE_REVOKE_URL,
    tokenInfoUrl: GOOGLE_TOKENINFO_URL,
    tokenInfoAuthStyle: 'query',
    scopes: ['https://www.googleapis.com/auth/contacts.readonly', 'https://www.googleapis.com/auth/userinfo.email'],
  },
  outlook: {
    authorizeUrl: MICROSOFT_AUTHORIZE_URL,
    tokenUrl: MICROSOFT_TOKEN_URL,
    tokenInfoUrl: MICROSOFT_GRAPH_ME_URL,
    tokenInfoAuthStyle: 'bearer',
    scopes: [
      'openid',
      'email',
      'profile',
      'offline_access',
      'User.Read',
      'Mail.Read',
      'Mail.ReadWrite',
      'Mail.Send',
    ],
  },
};

// Personal access token, not OAuth — Calendly's own published guidance
// ("use personal access tokens if you need to securely share data from
// your...Calendly account with an internal or private application that's
// not for use by others outside of your company") is the correct v1 fit
// for this hub's small, fixed, internal-admin use case, verified against
// Calendly's real, live OpenAPI spec (securitySchemes.personal_access_token:
// { type: http, scheme: bearer }).
export const API_KEY_PROVIDER_CONFIG: Record<'calendly' | 'apollo' | 'pipedrive' | 'whatsapp_business', ApiKeyProviderConfig> = {
  calendly: {
    verifyUrl: 'https://api.calendly.com/users/me',
    authHeaderStyle: 'bearer',
  },
  apollo: {
    verifyUrl: 'https://api.apollo.io/api/v1/auth/health',
    authHeaderStyle: 'x-api-key',
  },
  pipedrive: {
    verifyUrl: 'https://api.pipedrive.com/v1/users/me',
    authHeaderStyle: 'x-api-token',
  },
  whatsapp_business: {
    verifyUrl: 'https://graph.facebook.com/v21.0/me',
    authHeaderStyle: 'bearer',
  },
};

export function buildApiKeyVerifyHeaders(cfg: ApiKeyProviderConfig, apiKey: string): Record<string, string> {
  if (cfg.authHeaderStyle === 'x-api-key') {
    return {
      'x-api-key': apiKey,
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache',
    };
  }
  if (cfg.authHeaderStyle === 'x-api-token') {
    return {
      'x-api-token': apiKey,
      Accept: 'application/json',
    };
  }
  return { Authorization: `Bearer ${apiKey}` };
}

export function oauthConfigFor(provider: IntegrationProvider): OAuthProviderConfig | null {
  if (!isOAuthProvider(provider)) return null;
  return OAUTH_PROVIDER_CONFIG[provider as OAuthIntegrationProvider] || null;
}

export function apiKeyConfigFor(provider: IntegrationProvider): ApiKeyProviderConfig | null {
  if (isOAuthProvider(provider)) return null;
  return API_KEY_PROVIDER_CONFIG[provider as 'calendly' | 'apollo' | 'pipedrive' | 'whatsapp_business'] || null;
}

export function buildOAuthAuthorizeUrl(params: {
  provider: OAuthIntegrationProvider;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const cfg = OAUTH_PROVIDER_CONFIG[params.provider];
  const url = new URL(cfg.authorizeUrl);
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', cfg.scopes.join(' '));
  url.searchParams.set('state', params.state);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (params.provider === 'outlook') {
    url.searchParams.set('response_mode', 'query');
    url.searchParams.set('prompt', 'select_account');
  } else {
    // access_type=offline + prompt=select_account consent guarantees:
    // 1. Google renders the account chooser so reps can connect multiple accounts (issue 252)
    // 2. A refresh_token is returned on every connect/reconnect flow
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'select_account consent');
  }
  return url.toString();
}

export function buildGoogleAuthorizeUrl(params: {
  provider: 'google_calendar' | 'gmail' | 'google_contacts';
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  return buildOAuthAuthorizeUrl(params);
}

export const PROVIDER_LABELS: Record<IntegrationProvider, string> = {
  google_calendar: 'Google Calendar',
  gmail: 'Gmail',
  google_contacts: 'Google Contacts',
  outlook: 'Microsoft Outlook',
  calendly: 'Calendly',
  apollo: 'Apollo.io',
  pipedrive: 'Pipedrive CRM',
  whatsapp_business: 'WhatsApp Business (Cloud / Twilio)',
};
