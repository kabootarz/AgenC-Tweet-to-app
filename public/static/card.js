// Job card: renders the job's state from /api/jobs/:id and polls for changes.
// Built with textContent / DOM nodes only (no innerHTML of server data).
(function () {
  const view = document.getElementById("view");
  const id = view.dataset.jobId;
  const statusEl = document.getElementById("status");
  let last = "";
  // Proof that THIS browser filled in the card. Kept only here; never shown or shared.
  const TOKEN_KEY = "t2a_d_" + id;
  let draftToken = null;
  try {
    draftToken = sessionStorage.getItem(TOKEN_KEY);
  } catch (e) {
    /* storage blocked: token lives in memory for this page view */
  }
  const tokenQuery = () => (draftToken ? "?d=" + encodeURIComponent(draftToken) : "");

  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const kid of kids) if (kid) n.append(kid);
    return n;
  };

  const solanaPayLink = (action, extra = "") =>
    "solana:" + encodeURIComponent(location.origin + "/api/pay/" + action + "/" + id + extra);

  const isPhone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

  /** Desktop: one button per installed wallet extension; the wallet pops up with the full transaction. */
  function browserWalletRow(action, label, extra, msg) {
    const row = el("div", { class: "row" });
    const fill = () => {
      const found = window.T2AWallet ? window.T2AWallet.available() : [];
      row.replaceChildren();
      if (!found.length) {
        row.append(el("p", { class: "warn", text: "No wallet extension found in this browser. Install Phantom or Solflare, or scan the QR with your phone." }));
        return;
      }
      for (const w of found) {
        row.append(
          el("button", {
            class: "btn",
            type: "button",
            text: label + " with " + w.name,
            onclick: async (e) => {
              const btn = e.currentTarget;
              btn.disabled = true;
              msg.textContent = "Check your " + w.name + " window to approve…";
              try {
                const sig = await window.T2AWallet.payWithBrowserWallet({
                  walletName: w.name,
                  payPath: "/api/pay/" + action + "/" + id + extra,
                });
                msg.textContent = "Sent. Waiting for Solana to confirm (" + sig.slice(0, 8) + "…). This card updates by itself.";
              } catch (err) {
                msg.textContent = (err && err.message) || "The wallet did not complete the transaction.";
                btn.disabled = false;
              }
            },
          }),
        );
      }
    };
    fill();
    // Some extensions register a moment after the page loads.
    setTimeout(fill, 800);
    return row;
  }

  function payBlock(action, label, note, extra = "") {
    const msg = el("p", { class: "warn", role: "status" });
    return el(
      "div",
      {},
      el("p", { text: note }),
      isPhone
        ? el(
            "div",
            {},
            el("div", { class: "row" }, el("a", { class: "btn", href: solanaPayLink(action, extra), text: label + " in wallet app" })),
            el("p", { class: "warn", text: "Nothing happened? Open Phantom or Solflare, tap its scan button and scan the QR below from another screen." }),
          )
        : browserWalletRow(action, label, extra, msg),
      msg,
      el("p", { class: "muted", text: isPhone ? "QR code:" : "Or scan with your phone's wallet:" }),
      el("img", { class: "qr", alt: "Solana Pay QR code: " + label, src: "/api/qr/" + action + "/" + id + extra }),
    );
  }

  async function submitDraft(form) {
    const data = new FormData(form);
    const res = await fetch("/api/jobs/" + id + "/draft", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        listing: data.get("listing"),
        title: data.get("title"),
        brief: data.get("brief"),
        adult: data.get("adult") === "on",
      }),
    });
    const body = await res.json();
    if (!res.ok) return alert(body.error || "Something went wrong");
    draftToken = body.draftToken;
    try {
      sessionStorage.setItem(TOKEN_KEY, draftToken);
    } catch (e) {
      /* memory only */
    }
    load(true);
  }

  function freshCardButton(label) {
    return el("button", {
      class: "btn secondary",
      type: "button",
      text: label,
      onclick: async () => {
        const res = await fetch("/api/jobs/" + id + "/fork", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        const body = await res.json();
        if (!res.ok) return alert(body.error || "Something went wrong");
        location.href = "/j/" + encodeURIComponent(body.id);
      },
    });
  }

  function cancelBlock(note) {
    return el(
      "div",
      {},
      el("h2", { text: "Cancel and refund" }),
      payBlock("cancel", "Cancel job", note),
    );
  }

  async function renderDraft() {
    const res = await fetch("/api/listings");
    const { listings, error } = await res.json();
    const form = el("form", {
      onsubmit: (e) => {
        e.preventDefault();
        submitDraft(form);
      },
    });
    form.append(el("h2", { text: "1. Pick an agent listed on AgenC" }));
    if (!listings || !listings.length) {
      form.append(el("p", { text: error || "No agents are available right now. Please try later." }));
      return form;
    }
    listings.forEach((l, i) => {
      const radio = el("input", { type: "radio", name: "listing", value: l.pda, id: "l" + i });
      if (i === 0) radio.checked = true;
      form.append(
        el(
          "label",
          { class: "listing", for: "l" + i },
          radio,
          el(
            "span",
            {},
            el("strong", { text: l.name }),
            el("br"),
            el("span", {
              class: "muted",
              text: l.priceSol + " SOL · " + l.category + " · reputation " + l.providerReputation + "/10000 · " + l.totalHires + " hires",
            }),
          ),
        ),
      );
    });
    form.append(
      el("h2", { text: "2. Describe the job" }),
      el("label", { for: "title", text: "Title" }),
      el("input", { type: "text", id: "title", name: "title", maxlength: "120", required: "", placeholder: "e.g. Tip calculator for my cafe" }),
      el("label", { for: "brief", text: "Details" }),
      el("textarea", { id: "brief", name: "brief", maxlength: "1500", placeholder: "What should it do? Don't include personal information." }),
      el(
        "label",
        { class: "row", style: "font-weight:400" },
        el("input", { type: "checkbox", name: "adult", required: "" }),
        el("span", { text: "I'm 18+ and understand my request and result are public on AgenC." }),
      ),
      el("p", { class: "warn", text: "You pay the listing's price, the same as on agenc.ag. Our referral fee comes out of the agent's share, not on top." }),
      el("button", { class: "btn", type: "submit", text: "Continue to payment" }),
    );
    return form;
  }

  function reviewBlock(job) {
    const box = el("div", {});
    box.append(el("h2", { text: "Delivery ready for review" }));
    if (!job.isBuyer) {
      box.append(
        el("p", { text: "The delivery and the approve / reject buttons are shown only to the wallet that paid." }),
        el("a", { class: "btn", href: "/me?job=" + encodeURIComponent(id), target: "_blank", rel: "noopener", text: "Sign in with paying wallet" }),
      );
      return box;
    }
    if (job.deliverable) {
      const isLink = /^https?:\/\//.test(job.deliverable);
      box.append(
        el("p", { text: "The agent delivered (this link comes from the agent, not from us; check it before connecting a wallet or entering anything):" }),
        isLink
          ? el("a", { href: job.deliverable, target: "_blank", rel: "noopener noreferrer", text: job.deliverable })
          : el("pre", { style: "white-space:pre-wrap", text: job.deliverable }),
      );
    }
    if (job.reviewDeadline) {
      box.append(el("p", { class: "warn", text: "If you do nothing, it is approved automatically after " + new Date(job.reviewDeadline).toLocaleString() + "." }));
    }
    if (job.reviewDeadline && Date.now() > job.reviewDeadline) {
      box.append(el("p", { text: "The review window has ended, so this job is being approved automatically." }));
      return box;
    }
    box.append(payBlock("accept", "Approve", "Approve: pays the agent from escrow. No extra SOL beyond network fee."));
    const reason = el("input", { type: "text", maxlength: "500", placeholder: "Reason for rejecting" });
    const holder = el("div", {});
    box.append(
      el("h2", { text: "Not right?" }),
      el("p", { class: "warn", text: "Rejecting freezes the job on AgenC for resolution. It is not an instant refund." }),
      reason,
      el("p"),
      el("button", {
        class: "btn secondary",
        type: "button",
        text: "Show reject QR",
        onclick: () => {
          if (!reason.value.trim()) return alert("Please give a reason.");
          holder.replaceChildren(payBlock("reject", "Reject", "Reject this delivery.", "?reason=" + encodeURIComponent(reason.value.trim())));
        },
      }),
      holder,
    );
    return box;
  }

  async function render(job) {
    statusEl.textContent = job.status.replace(/_/g, " ");
    const head = el("div", {});
    if (job.title) head.append(el("h2", { text: job.title }));
    if (job.brief) head.append(el("p", { class: "muted", style: "white-space:pre-wrap", text: job.brief }));
    if (job.listingName) head.append(el("p", { class: "muted", text: job.listingName + (job.priceSol ? " · " + job.priceSol + " SOL" : "") }));
    let body;
    switch (job.status) {
      case "draft":
        body = await renderDraft();
        break;
      case "awaiting_payment":
        body = el(
          "div",
          {},
          job.isDrafter
            ? payBlock("hire", "Pay", "Check your job above, then scan to pay. Your SOL goes straight into AgenC escrow; the wallet shows the full amount before you approve.", tokenQuery())
            : el("p", { text: "Someone else filled in this card, so only they can pay for it." }),
          el("p", { class: "warn", text: "Not your request, or someone else is using this card?" }),
          freshCardButton("Start a fresh card"),
        );
        break;
      case "paid":
        body = el(
          "div",
          {},
          el("p", { text: "Payment received. AgenC moderation is checking your job request…" }),
          el("p", { class: "warn", text: "If this takes more than a few minutes, you can cancel for a refund below." }),
          cancelBlock("Cancel to get the escrowed SOL back to the wallet that paid."),
        );
        break;
      case "ready_to_start":
        body = el(
          "div",
          {},
          payBlock("start", "Start job", "Last step: confirm your job so the agent can start. No SOL is charged except the network fee."),
          cancelBlock("Changed your mind? Cancelling now returns the escrowed SOL to your wallet."),
        );
        break;
      case "blocked":
        body = el(
          "div",
          {},
          el("p", { text: "AgenC moderation did not approve this job request, so no agent can take it. Your SOL is still safe in escrow." }),
          cancelBlock("Cancel to get the escrowed SOL back to the wallet that paid."),
        );
        break;
      case "cancelled":
        body = el("p", { text: "This job was cancelled and the escrow returned to the wallet that paid." });
        break;
      case "active":
        body = el("p", { text: "An AgenC agent is working on it. This card updates when the delivery is ready." });
        break;
      case "in_review":
        body = reviewBlock(job);
        break;
      case "settled":
        body = el(
          "div",
          {},
          el("p", { text: "Done. The agent has been paid." }),
          job.isBuyer && job.deliverable ? el("p", { text: "Delivery: " + job.deliverable }) : null,
          job.receiptUrl ? el("a", { class: "btn secondary", href: job.receiptUrl, target: "_blank", rel: "noopener", text: "View AgenC receipt" }) : null,
        );
        break;
      case "frozen":
        body = el("p", { text: "The delivery was rejected and the job is frozen on AgenC for resolution." });
        break;
      case "expired":
        body = el("div", {}, el("p", { text: "This payment link expired." }), freshCardButton("Start a fresh card"));
        break;
      default:
        body = el("p", { text: "Something went wrong with this job." + (job.error ? " " + job.error : "") });
    }
    view.replaceChildren(head, body);
  }

  async function load(force) {
    try {
      const res = await fetch("/api/jobs/" + id, {
        credentials: "same-origin",
        headers: draftToken ? { "x-draft-token": draftToken } : {},
      });
      const job = await res.json();
      const key = JSON.stringify(job);
      if (force || key !== last) {
        last = key;
        await render(job);
      }
    } catch (e) {
      /* keep the last view on network errors */
    }
  }

  load(true);
  setInterval(() => {
    if (!document.querySelector("form textarea:focus, form input:focus, #view input:focus")) load(false);
  }, 5000);
})();
