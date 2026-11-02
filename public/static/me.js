// "My jobs": Sign-In With Solana using the browser wallet (Phantom, Solflare, Backpack).
(function () {
  const params = new URLSearchParams(location.search);
  const returnJob = params.get("job");
  const hint = document.getElementById("hint");
  const jobsEl = document.getElementById("jobs");

  const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  function base58(bytes) {
    let digits = [0];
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

  const provider = () =>
    (window.phantom && window.phantom.solana) || window.solflare || (window.backpack && window.backpack.solana) || window.solana;

  async function showJobs() {
    const res = await fetch("/api/me/jobs", { credentials: "same-origin" });
    if (!res.ok) return false;
    const { jobs } = await res.json();
    jobsEl.replaceChildren();
    if (!jobs.length) jobsEl.append(Object.assign(document.createElement("p"), { textContent: "No jobs for this wallet yet." }));
    for (const j of jobs) {
      const a = document.createElement("a");
      a.className = "card";
      a.style.display = "block";
      a.style.color = "inherit";
      a.href = "/j/" + encodeURIComponent(j.id);
      a.textContent = (j.title || "Untitled job") + " — " + j.status.replace(/_/g, " ");
      jobsEl.append(a);
    }
    return true;
  }

  async function signIn() {
    const p = provider();
    if (!p) {
      hint.textContent = "No wallet found in this browser. Opening in Phantom…";
      location.href = "https://phantom.app/ul/browse/" + encodeURIComponent(location.href) + "?ref=" + encodeURIComponent(location.origin);
      return;
    }
    const conn = await p.connect();
    const wallet = (conn && conn.publicKey ? conn.publicKey : p.publicKey).toString();
    const n = await (await fetch("/api/auth/nonce?wallet=" + encodeURIComponent(wallet))).json();
    const signed = await p.signMessage(new TextEncoder().encode(n.message), "utf8");
    const sig = signed.signature || signed;
    const res = await fetch("/api/auth/verify", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet, nonce: n.nonce, issuedAt: n.issuedAt, signature: base58(sig) }),
    });
    if (!res.ok) {
      hint.textContent = "Sign-in failed. Please try again.";
      return;
    }
    if (returnJob) location.href = "/j/" + encodeURIComponent(returnJob);
    else {
      hint.textContent = "Signed in as " + wallet.slice(0, 4) + "…" + wallet.slice(-4);
      showJobs();
    }
  }

  document.getElementById("signin").addEventListener("click", () => signIn().catch((e) => (hint.textContent = String(e.message || e))));
  showJobs();
})();
