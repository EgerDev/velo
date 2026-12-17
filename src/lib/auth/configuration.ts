export type FederatedAuthInput = {
  readonly grokClientId: string | undefined;
  readonly grokClientSecret: string | undefined;
};

export type AuthConfigurationInput = FederatedAuthInput & {
  readonly authDisabled: boolean;
  readonly emailAndPasswordEnabled: boolean;
};

/** Federation is usable only when the whole broker credential pair exists. */
export function federatedOAuthConfigured(input: FederatedAuthInput): boolean {
  return Boolean(input.grokClientId?.trim() && input.grokClientSecret?.trim());
}

/** True when a real sign-in method can produce sessions this app should honor. */
export function appAuthConfigured(input: AuthConfigurationInput): boolean {
  if (input.authDisabled) return false;
  return input.emailAndPasswordEnabled || federatedOAuthConfigured(input);
}
