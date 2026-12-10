// The account page's sections (/account?tab=…). The ids are also the old
// in-page anchors (/account#security), which emails already sent still use:
// account-tabs.tsx sends those to the matching tab.

export const ACCOUNT_TABS = [
  { id: "profile", label: "Profile" },
  { id: "plan", label: "Plan & billing" },
  { id: "security", label: "Security" },
  { id: "emails", label: "Notifications" },
  { id: "api-keys", label: "API & MCP" },
] as const;

export type AccountTab = (typeof ACCOUNT_TABS)[number]["id"];

export const isAccountTab = (value: unknown): value is AccountTab => ACCOUNT_TABS.some((t) => t.id === value);

/** The address of a tab. Profile is the page itself. */
export const accountTabHref = (tab: AccountTab) => (tab === "profile" ? "/account" : `/account?tab=${tab}`);

/**
 * Which tab a visit opens: the one it names, else the one its other
 * parameters belong to (a two-step setup, a billing note, a finished
 * checkout), else Profile.
 */
export function accountTabFor(params: Record<string, string | string[] | undefined>): AccountTab {
  if (isAccountTab(params.tab)) return params.tab;
  if (params.two_step !== undefined) return "security";
  if (params.billing !== undefined || params.checkout !== undefined) return "plan";
  return "profile";
}
