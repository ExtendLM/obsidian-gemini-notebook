// The Google account the sidebar works in.

import { describe, expect, it } from "vitest";

import { currentAccount, uniqueAccounts } from "../src/accounts";
import type { Account } from "../src/mcp/api";

const account = (authUserId: string, more: Partial<Account> = {}): Account => ({ extensionConnection: "browser-1", authUserId, isSelected: false, ...more });

describe("the account in use", () => {
  const accounts = [account("0", { email: "first@example.com" }), account("1", { isSelected: true }), account("2")];

  it("is the one chosen in the sidebar, account 0 included", () => {
    expect(currentAccount(accounts, "0", "2")?.authUserId).toBe("0");
    expect(currentAccount(accounts, "2", "0")?.authUserId).toBe("2");
  });

  it("is the chosen notebook's account when none was chosen yet", () => {
    expect(currentAccount(accounts, undefined, "0")?.authUserId).toBe("0");
    expect(currentAccount(accounts, undefined, "2")?.authUserId).toBe("2");
  });

  it("is the one the browser has selected, or the first, when nothing else says", () => {
    expect(currentAccount(accounts, undefined, undefined)?.authUserId).toBe("1");
    expect(currentAccount([account("0"), account("1")], undefined, undefined)?.authUserId).toBe("0");
  });

  it("falls back when the chosen account is no longer signed in", () => {
    expect(currentAccount(accounts, "7", "2")?.authUserId).toBe("2");
    expect(currentAccount(accounts, "7", "8")?.authUserId).toBe("1");
    expect(currentAccount([], "0", "0")).toBeUndefined();
  });

  it("lists an account once when two browsers have it", () => {
    const twice = [account("0"), account("1"), account("0", { extensionConnection: "browser-2" })];
    expect(uniqueAccounts(twice).map((item) => item.extensionConnection + ":" + item.authUserId)).toEqual(["browser-1:0", "browser-1:1"]);
  });
});
