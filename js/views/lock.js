/* Sign-in gate — the app requires an account.

   Cloudflare Access handles the actual sign-in (it emails a one-time code),
   so this screen only appears when that session has run out or the device
   is offline with nobody remembered. Signing in reloads the page through
   Cloudflare's login, which brings you straight back. */

import { h } from '../ui.js';
import { signIn, refreshUser } from '../auth.js';

export function render(root) {
  const view = h(`<div class="view" style="display:flex;flex-direction:column;justify-content:center;min-height:82vh;padding-bottom:30px">
    <div style="text-align:center;margin-bottom:24px">
      <img src="./icons/icon-180.png" alt="" style="width:86px;height:86px;border-radius:24px;box-shadow:var(--shadow-lg)">
      <h1 style="font-size:30px;font-weight:680;letter-spacing:-.024em;margin:16px 0 6px;
          background:linear-gradient(97deg,var(--tan-bright),#F3E4CE 46%,var(--tan));
          -webkit-background-clip:text;background-clip:text;color:transparent">Brewlog</h1>
      <div class="hint" style="margin:0">Sign in to open your coffee log.</div>
    </div>

    <div class="glass card-pad">
      <div class="hint" style="margin-bottom:13px">
        You'll get a one-time code by email from Cloudflare, then come straight back here.
      </div>
      <button class="btn-primary btn-block" data-signin>Sign in</button>
      <div class="hint" data-status style="margin-top:10px"></div>
    </div>
  </div>`);

  const status = view.querySelector('[data-status]');
  view.querySelector('[data-signin]').onclick = async (e) => {
    if (!navigator.onLine) {
      status.textContent = 'You are offline. Connect to the internet to sign in.';
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Opening sign-in…';
    /* Maybe the session is fine and only this tab thought otherwise. */
    if (await refreshUser()) return;   // onAuthChange re-routes into the app
    await signIn();
  };

  root.appendChild(view);
}
