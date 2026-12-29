// The Google account the sidebar works in. It is chosen once, at the top of the sidebar, and every action uses
// it: choosing or making a notebook asks no question about the account.

import type { Account } from "./mcp/api";

/** One entry per account number: the same account can be signed in in two connected browsers. */
export const uniqueAccounts = (accounts: readonly Account[]): Account[] => accounts.filter((account, index) => accounts.findIndex((other) => other.authUserId === account.authUserId) === index);

/**
 * The account in use: the one chosen in the sidebar, else the chosen notebook's, else the one the browser
 * has selected, else the first. The number is a string and "0" is a valid one. Undefined without accounts.
 */
export const currentAccount = (accounts: readonly Account[], chosenId: string | undefined, notebookAccountId: string | undefined): Account | undefined => {
  const byId = (id: string | undefined): Account | undefined => (id === undefined ? undefined : accounts.find((account) => account.authUserId === id));
  return byId(chosenId) ?? byId(notebookAccountId) ?? accounts.find((account) => account.isSelected) ?? accounts[0];
};
