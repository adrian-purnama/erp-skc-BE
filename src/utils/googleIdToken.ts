/** Identity from a verified Google ID token. */
export interface GoogleIdentity {
  /** Stable Google account id. */
  sub: string;
  email: string;
}

const TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo";
const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);

/**
 * Checks a Google ID token (from Google Identity Services) with Google's
 * tokeninfo endpoint: signature, audience (our client id), issuer, expiry and
 * a verified email. Throws a user-facing Error when it is not acceptable.
 */
export async function verifyGoogleIdToken(
  idToken: string,
  clientId: string,
): Promise<GoogleIdentity> {
  let response: Response;
  try {
    response = await fetch(
      `${TOKENINFO_URL}?id_token=${encodeURIComponent(idToken)}`,
      { signal: AbortSignal.timeout(10_000) },
    );
  } catch {
    throw new Error("Could not reach Google, please try again");
  }
  if (!response.ok) {
    throw new Error("Invalid Google sign-in, please try again");
  }

  const info = (await response.json()) as Record<string, unknown>;
  const str = (key: string) =>
    typeof info[key] === "string" ? (info[key] as string) : "";

  const expSeconds = Number(str("exp"));
  if (
    str("aud") !== clientId ||
    !GOOGLE_ISSUERS.has(str("iss")) ||
    !Number.isFinite(expSeconds) ||
    expSeconds * 1000 <= Date.now() ||
    !str("sub")
  ) {
    throw new Error("Invalid Google sign-in, please try again");
  }

  const verified = info.email_verified === true || str("email_verified") === "true";
  const email = str("email").trim().toLowerCase();
  if (!email || !verified) {
    throw new Error("Your Google account email is not verified");
  }

  return { sub: str("sub"), email };
}
