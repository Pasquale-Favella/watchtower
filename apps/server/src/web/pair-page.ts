import { BROWSER_KEY_STORAGE } from '@watchtower/shared/rpc/web'

/** Shown to a browser that is not paired. Holds no data, so anyone who reaches the server may load it. */
export const PAIR_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icon-192.png">
<title>Watchtower</title>
<style>
:root { color-scheme: light dark; font: 16px/1.5 system-ui, sans-serif; }
body { margin: 0; min-height: 100dvh; display: grid; place-items: center; }
main { width: min(22rem, calc(100vw - 3rem)); display: grid; gap: 1rem; text-align: center; }
img { width: 4.5rem; height: 4.5rem; border-radius: 1rem; margin: 0 auto; }
h1 { font-size: 1.25rem; margin: 0; }
p { margin: 0; opacity: .75; }
form { display: grid; gap: .75rem; }
input { font: 600 1.5rem/1 ui-monospace, monospace; letter-spacing: .15em; text-align: center; text-transform: uppercase; padding: .85rem; border: 1px solid color-mix(in srgb, currentColor 30%, transparent); border-radius: .75rem; background: transparent; color: inherit; min-width: 0; }
button { font: 600 1rem/1 system-ui, sans-serif; padding: 1rem; border: 0; border-radius: .75rem; background: #007a96; color: #fff; }
button:disabled { opacity: .5; }
[role=alert] { color: #d33; opacity: 1; min-height: 1.5em; }
</style>
</head>
<body>
<main>
<img src="/icon-192.png" alt="">
<h1>Connect to Watchtower</h1>
<p id="install" hidden>To keep it as an app, first choose Share, then Add to Home Screen. Open it from there and enter the code.</p>
<form>
<label for="code">Enter the code that <code>watchtower pair</code> shows</label>
<input id="code" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="9" required>
<button>Connect</button>
</form>
<p role="alert"></p>
</main>
<script src="/pair.js"></script>
</body>
</html>
`

export const PAIR_SCRIPT = `const form = document.querySelector('form')
const code = document.getElementById('code')
const button = document.querySelector('button')
const problem = document.querySelector('[role=alert]')
const ios = navigator.standalone === false
document.getElementById('install').hidden = !ios
const names = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Mac/, 'Mac'], [/Windows/, 'Windows'], [/Linux/, 'Linux']]
const name = (names.find(([pattern]) => pattern.test(navigator.userAgent)) || [, 'Browser'])[1]
async function pair() {
  button.disabled = true
  problem.textContent = ''
  try {
    const response = await fetch('/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code.value, name }) })
    if (response.ok) {
      localStorage.setItem('${BROWSER_KEY_STORAGE}', (await response.json()).key)
      return location.replace('/')
    }
    problem.textContent = response.status === 403 ? 'This code is wrong or too old. Run watchtower pair again.' : 'Could not connect. Try again.'
  } catch {
    problem.textContent = 'Watchtower does not answer. Check that the computer is on.'
  }
  button.disabled = false
}
form.addEventListener('submit', event => { event.preventDefault(); void pair() })
if (location.hash.length > 1) {
  code.value = decodeURIComponent(location.hash.slice(1))
  history.replaceState(null, '', location.pathname)
  // On iOS the installed app does not share this browser's sign-in, so the code is left for it.
  if (!ios) void pair()
}
`
