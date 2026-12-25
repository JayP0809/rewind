// Whether this copy of Rewind offers sign-in. The browser learns only that: the settings
// themselves stay on the server (src/lib/auth/config.ts), and next.config.ts turns "all of
// them are present and valid" into one build-time flag.

export interface AccountConfig {
  signInAvailable: boolean;
}

/** Where a person lands after signing out: the guest demo, never the site root. */
export const AFTER_SIGN_OUT_PATH = "/app";

export function readAccountConfig(flag: string | undefined): AccountConfig {
  return { signInAvailable: flag === "on" };
}
