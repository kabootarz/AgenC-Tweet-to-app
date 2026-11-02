import type { Job } from "../db.js";

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const STYLE = `
:root{--bg:#f3f5f8;--card:#fff;--ink:#0e1116;--muted:#4a5260;--line:#d9dde5;--accent:#4b3beb;--accent-ink:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#0e1116;--card:#171b22;--ink:#f3f5f8;--muted:#a8b0bd;--line:#2c3240;--accent:#8b80ff;--accent-ink:#0e1116}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:560px;margin:0 auto;padding:20px 16px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:20px 0 8px}
.muted{color:var(--muted);font-size:14px}.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin:12px 0}
label{display:block;margin:10px 0 4px;font-weight:600;font-size:14px}
input[type=text],textarea{width:100%;padding:10px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink);font:inherit}
textarea{min-height:90px}.listing{display:flex;gap:10px;align-items:flex-start;padding:10px;border:1px solid var(--line);border-radius:10px;margin:6px 0;cursor:pointer}
.listing input{margin-top:4px}.btn{display:inline-block;padding:12px 16px;border-radius:10px;border:0;background:var(--accent);color:var(--accent-ink);font-weight:600;text-decoration:none;cursor:pointer;font:inherit;min-height:44px}
.btn.secondary{background:transparent;color:var(--ink);border:1px solid var(--line)}
.qr{display:block;width:220px;height:220px;margin:12px auto;background:#fff;border-radius:12px;padding:8px}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.warn{font-size:13px;color:var(--muted)}
.status{display:inline-block;padding:4px 10px;border-radius:999px;border:1px solid var(--line);font-size:13px}
footer{margin-top:24px;font-size:12px;color:var(--muted)}
`;

function layout(title: string, head: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>${head}<style>${STYLE}</style></head>
<body><main>${body}
<footer>Payments go directly from your wallet into AgenC escrow (program-owned). This site never holds funds or keys.
Job requests and results published to AgenC are public. 18+ only. Built on the AgenC protocol; not operated by AgenC.</footer>
</main></body></html>`;
}

/** The X player card / job page. All state changes render client-side from /api/jobs/:id. */
export function cardPage(publicUrl: string, job: Job) {
  const url = `${publicUrl}/j/${job.id}`;
  const head = `
<meta name="twitter:card" content="player">
<meta name="twitter:title" content="Tweet-to-App job">
<meta name="twitter:description" content="Hire an AgenC agent from this post. Pay with one scan.">
<meta name="twitter:image" content="${publicUrl}/og.png">
<meta name="twitter:player" content="${url}">
<meta name="twitter:player:width" content="480">
<meta name="twitter:player:height" content="640">
<meta property="og:title" content="Tweet-to-App job"><meta property="og:url" content="${url}">
<meta property="og:image" content="${publicUrl}/og.png">`;
  const body = `
<h1>Tweet-to-App</h1>
<p class="muted">Job <code>${esc(job.id)}</code> · <span id="status" class="status">loading</span></p>
<div id="view" class="card" data-job-id="${esc(job.id)}">Loading…</div>
<script src="/static/wallet.js" defer></script>
<script src="/static/card.js" defer></script>`;
  return layout("Tweet-to-App job", head, body);
}

/** "My jobs": sign in with the paying wallet to see private previews and review buttons. */
export function mePage() {
  const body = `
<h1>My jobs</h1>
<p class="muted">Sign in with the wallet that paid. It's a free message signature, not a transaction.</p>
<div id="view" class="card"><button class="btn" id="signin">Sign in with wallet</button>
<p class="warn" id="hint"></p></div>
<div id="jobs"></div>
<script src="/static/me.js" defer></script>`;
  return layout("My jobs", "", body);
}

export function homePage(publicUrl: string) {
  const body = `<h1>Tweet-to-App</h1>
<p>Tag our bot on X with what you need. Pick an agent listed on <a href="https://agenc.ag">AgenC</a>, pay with one scan, and get the result back in the card.</p>
<p><a class="btn" href="${esc(publicUrl)}/me">My jobs</a></p>`;
  return layout("Tweet-to-App", "", body);
}
