import { formatSize } from '../format';
import { quote } from '../shell';
import { curlCommand, type SharedFile } from './link';

const styles = `
:root { --pink: #fd366e; --bg: #f4f4f7; --card: #fff; --text: #19191c; --muted: #6c6c71; --line: #e8e8ec; --code: #f6f6f8; }
@media (prefers-color-scheme: dark) { :root { --bg: #111113; --card: #19191c; --text: #ededf0; --muted: #97979b; --line: #2d2d31; --code: #222226; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; background: var(--bg); color: var(--text); font: 15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; display: grid; place-items: center; padding: 2rem 1rem; }
main { width: 100%; max-width: 44rem; background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: clamp(1.25rem, 4vw, 2rem); }
header { display: flex; align-items: center; gap: 0.75rem; margin-bottom: 1.5rem; }
h1 { font-size: 1.25rem; margin: 0; flex: 1; }
.badge { display: inline-flex; align-items: center; gap: 0.35rem; font-size: 0.8rem; color: var(--pink); border: 1px solid var(--pink); border-radius: 999px; padding: 0.15rem 0.6rem; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 0.45rem 1.25rem; margin: 0 0 1.75rem; }
dt { color: var(--muted); }
dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
code, pre { font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.download { display: block; text-align: center; background: var(--pink); color: #fff; font-weight: 600; text-decoration: none; padding: 0.85rem; border-radius: 10px; }
.download:hover { background: #e92d62; }
h2 { font-size: 0.95rem; margin: 1.75rem 0 0.4rem; display: flex; align-items: center; gap: 0.5rem; }
h2 span { display: inline-grid; place-items: center; width: 1.35rem; height: 1.35rem; border-radius: 50%; background: var(--pink); color: #fff; font-size: 0.75rem; }
p { margin: 0 0 0.6rem; color: var(--muted); }
p code { color: var(--text); }
.cmd { background: var(--code); border: 1px solid var(--line); border-radius: 8px; padding: 0.75rem 0.85rem; margin: 0; overflow-x: auto; }
a:focus-visible { outline: 2px solid var(--pink); outline-offset: 2px; }
footer { margin-top: 1.75rem; padding-top: 1rem; border-top: 1px solid var(--line); font-size: 0.8rem; color: var(--muted); }
`;

const lock = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;

function escape(text: string): string {
    return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** The page behind a link: the download and how to restore it. */
export function sharePage(share: SharedFile): string {
    const name = escape(share.name);
    const command = (text: string) => `<pre class="cmd">${escape(text)}</pre>`;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>Appwrite backup · ${name}</title>
<style>${styles}</style>
</head>
<body>
<main>
<header>
<h1>Appwrite backup</h1>
<span class="badge">${lock}Encrypted</span>
</header>
<dl>
<dt>File</dt><dd><code>${name}</code></dd>
<dt>Size</dt><dd>${formatSize(share.size)}</dd>
<dt>Expires</dt><dd>${new Date(share.deadline).toUTCString()}</dd>
</dl>
<a class="download" href="${escape(encodeURIComponent(share.name))}" download>Download backup</a>
<h2><span>1</span>Or download with curl</h2>
<p>Asks for the password and resumes if the connection drops.</p>
${command(curlCommand(share))}
<h2><span>2</span>Restore it</h2>
<p>Put it in <code>backups/</code> next to your <code>appwrite/</code> folder, then run <code>abr restore</code> and enter the backup's passphrase. Or decrypt it yourself:</p>
${command(`gpg -d ${quote(share.name)} > ${quote(share.name.replace(/\.gpg$/, ''))}`)}
<footer>Shared with ABR. The password and passphrase come from the sender, separately from this link.</footer>
</main>
</body>
</html>
`;
}
