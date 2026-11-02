// Pay from a browser wallet extension (Phantom, Solflare, Backpack) using the Wallet Standard.
// The server builds the exact same transaction it gives a QR-scanning wallet; the wallet shows it
// in full and the user approves it there. This file never sees or handles keys.
(function () {
  const CHAIN = "solana:mainnet";
  const SIGN_AND_SEND = "solana:signAndSendTransaction";
  const wallets = [];
  const api = {
    register(...ws) {
      for (const w of ws) if (!wallets.includes(w)) wallets.push(w);
      return () => {};
    },
  };
  window.addEventListener("wallet-standard:register-wallet", (e) => {
    try {
      e.detail(api);
    } catch (err) {
      /* ignore a misbehaving wallet */
    }
  });
  try {
    window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
  } catch (err) {
    /* very old browser */
  }

  const usable = () =>
    wallets.filter(
      (w) =>
        w.features &&
        w.features["standard:connect"] &&
        w.features[SIGN_AND_SEND] &&
        (w.chains || []).includes(CHAIN),
    );

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  function base58(bytes) {
    const digits = [0];
    for (const b of bytes) {
      let carry = b;
      for (let i = 0; i < digits.length; i++) {
        carry += digits[i] << 8;
        digits[i] = carry % 58;
        carry = (carry / 58) | 0;
      }
      while (carry) {
        digits.push(carry % 58);
        carry = (carry / 58) | 0;
      }
    }
    let out = "";
    for (const b of bytes) {
      if (b !== 0) break;
      out += "1";
    }
    for (let i = digits.length - 1; i >= 0; i--) out += ALPHABET[digits[i]];
    return out;
  }

  /**
   * Ask the server for the transaction for this wallet, then hand it to the wallet to approve.
   * Returns the transaction signature (base58). Throws an Error with a readable message on failure.
   */
  async function payWithBrowserWallet({ walletName, payPath, headers }) {
    const list = usable();
    const wallet = list.find((w) => w.name === walletName) || list[0];
    if (!wallet) throw new Error("No Solana wallet extension found in this browser.");
    const { accounts } = await wallet.features["standard:connect"].connect();
    const account = (accounts || []).find((a) => (a.chains || [CHAIN]).includes(CHAIN)) || (accounts || [])[0];
    if (!account) throw new Error("The wallet did not share an account.");

    const res = await fetch(payPath, {
      method: "POST",
      headers: Object.assign({ "content-type": "application/json" }, headers || {}),
      body: JSON.stringify({ account: account.address }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.transaction) throw new Error(body.error || body.message || "Could not prepare the transaction. Please try again.");

    const [result] = await wallet.features[SIGN_AND_SEND].signAndSendTransaction({
      account,
      chain: CHAIN,
      transaction: base64ToBytes(body.transaction),
    });
    return base58(result.signature);
  }

  window.T2AWallet = {
    available: () => usable().map((w) => ({ name: w.name, icon: w.icon })),
    payWithBrowserWallet,
  };
})();
