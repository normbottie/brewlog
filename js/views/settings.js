/* Settings — sync, image rendering, backup. */

import * as sb from '../supabase.js';
import { exportBackup, importBackup, sync, syncState, listBeans, listCafes, markSettingsDirty,
         myProfile, saveMyProfile, sharingMembers,
         isAdmin, allMembers, pendingMembers, setMemberApproval, removeMember } from '../store.js';
import {
  PROVIDERS, getImageAPIConfig, setImageAPIConfig, clearImageAPIConfig,
} from '../imaging.js';
import { h, esc, toast, confirmSheet, ownerBadge } from '../ui.js';
import { signIn, signOut, currentUser, isSignedIn, redirectURL } from '../auth.js';
import { GEMINI_PROXY } from '../config.js';
import { pushState, enablePush, disablePush, testPush, standalone, postsPref, setPostsPref } from '../push.js';
import { seedDemoData } from '../seed.js';

/* One member in the admin list. Pending accounts sort to the top and get
   the primary button, since letting someone in is the action you came for. */
function memberRow(m, me) {
  const you = m.user_id === me;
  const state = m.is_admin ? 'admin' : m.approved ? 'approved' : 'pending';
  return `<div class="member-row ${state}">
    <div style="min-width:0;flex:1">
      <div class="nm">${esc(m.display_name || 'Unnamed member')}${you ? ' (you)' : ''}</div>
      <div class="hint" style="margin:2px 0 0">${
        m.is_admin ? 'Admin' : m.approved ? 'Approved' : 'Waiting for approval'
      }${m.share_log ? ' · sharing' : ''}</div>
    </div>
    ${you || m.is_admin ? '' : `
      ${m.approved
        ? `<button class="btn-sm" data-revoke="${esc(m.user_id)}">Revoke</button>`
        : `<button class="btn-sm btn-primary" data-approve="${esc(m.user_id)}">Approve</button>`}
      <button class="btn-sm" data-remove="${esc(m.user_id)}">Remove</button>
    `}
  </div>`;
}

export async function render(root) {
  const cfg = sb.getConfig();
  const img = getImageAPIConfig();
  const user = currentUser();
  const prof = myProfile();
  const others = sharingMembers();
  const admin = isAdmin();
  const members = admin ? allMembers() : [];
  const pending = admin ? pendingMembers() : [];
  const me = prof?.user_id || null;
  const beans = await listBeans();
  const cafes = await listCafes();

  const view = h(`<div>
    <div class="topbar"><div><h1>Settings</h1><div class="sub">${admin ? 'Sync, rendering, backup' : 'Account and sync'}</div></div></div>
    <div class="view">

      <details class="fold" open data-fold="account">
      <summary><span>Account</span></summary>
      <div class="glass card-pad">
        ${isSignedIn() ? `
          <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px">
            <div class="avatar" style="width:42px;height:42px;border-radius:13px;display:grid;
                 place-items:center;font-weight:700;color:#1B1410;
                 background:linear-gradient(163deg,var(--tan-bright),#A98A62)">
              ${esc((user?.email || '?').charAt(0).toUpperCase())}
            </div>
            <div style="min-width:0">
              <div style="font-weight:600">Signed in</div>
              <div class="hint" style="margin:0;overflow:hidden;text-overflow:ellipsis">${esc(user?.email || '')}</div>
            </div>
          </div>
          <div class="field">
            <label for="s-name">Display name</label>
            <input id="s-name" data-name placeholder="Norm"
                   value="${esc(prof?.display_name || '')}">
            <div class="hint">Shown on entries you share. Your email is never shown.</div>
          </div>

          <label class="share-row">
            <div style="flex:1;min-width:0">
              <div style="font-weight:600;font-size:15px">Share my log</div>
              <div class="hint" style="margin:2px 0 0">
                Lets other members see (but never edit) your beans and cafés.
              </div>
            </div>
            <input type="checkbox" data-share ${prof?.share_log ? 'checked' : ''}>
            <span class="switch"></span>
          </label>
          <button class="btn-primary btn-block" data-saveprof style="margin-top:12px">Save profile</button>
          <div class="hint" data-profstatus style="margin-top:9px"></div>

          ${others.length ? `<div class="hint" style="margin-top:14px">
            Sharing with you: ${others.map(p => ownerBadge(p)).join(' ')}
          </div>` : `<div class="hint" style="margin-top:14px">
            Nobody else is sharing yet — the Everyone toggle appears once someone does.
          </div>`}

          ${admin ? `
          <div style="border-top:1px solid var(--glass-brd);margin:18px 0 14px"></div>
          <div style="font-weight:600;font-size:15px" data-memberscount>
            Members${pending.length ? ` · ${pending.length} waiting` : ''}
          </div>
          <div class="hint" style="margin:3px 0 12px">
            You are an admin: you approve new accounts, and you can correct
            anyone's entries.
          </div>
          <div data-members>${members.map(m => memberRow(m, me)).join('')}</div>
          <div class="hint" data-memberstatus style="margin-top:9px"></div>
          ` : ''}

          <div style="border-top:1px solid var(--glass-brd);margin:18px 0 14px"></div>
          <button class="btn-block" data-signout>Sign out</button>
          <div class="hint" style="margin-top:10px">
            Signing out leaves this device's data in place; it stops syncing until you sign back in.
          </div>
        ` : `
          <div class="hint" style="margin-bottom:13px">
            Sign in to sync your log across devices. No password — Cloudflare emails
            you a one-time code and brings you back here.
          </div>
          <button class="btn-primary btn-block" data-signin>Sign in</button>
          <div class="hint" data-authstatus style="margin-top:10px"></div>
        `}
      </div>
      </details>

      <details class="fold" data-fold="notify">
        <summary><span>Notifications</span><span class="fold-note" data-push-note></span></summary>
      <div class="glass card-pad">
        <div class="hint" data-push-msg style="margin-bottom:13px">Checking…</div>
        <div style="display:flex;gap:9px">
          <button class="btn-primary" style="flex:1" data-push-on hidden>Turn on notifications</button>
          <button class="btn" style="flex:1" data-push-test hidden>Send a test</button>
          <button class="btn-danger" data-push-off hidden>Turn off</button>
        </div>
        <label class="share-row" data-push-posts-row hidden style="margin-top:14px">
          <div style="flex:1;min-width:0">
            <div style="font-weight:600;font-size:15px">New posts</div>
            <div class="hint" style="margin:2px 0 0">Also tell me when someone goes to a café, wants to go to one, or opens a new bag. At most one per person every 3 hours.</div>
          </div>
          <input type="checkbox" data-push-posts>
          <span class="switch"></span>
        </label>
        <label class="share-row" data-push-brews-row hidden style="margin-top:10px">
          <div style="flex:1;min-width:0">
            <div style="font-weight:600;font-size:15px">Brews too</div>
            <div class="hint" style="margin:2px 0 0">Include brews and shots. Several of the same bag count as one.</div>
          </div>
          <input type="checkbox" data-push-brews>
          <span class="switch"></span>
        </label>
      </div>
      </details>

      <details class="fold" data-fold="sync">
        <summary>
          <span>Sync</span>
          <span class="fold-note"><span class="sync-dot ${syncState.status === 'on' ? 'on' : syncState.status === 'err' ? 'err' : ''}" data-sync-dot></span></span>
        </summary>
      <div class="glass card-pad">
        <div style="display:flex;align-items:center;gap:9px;margin-bottom:3px">
          <span class="sync-dot ${syncState.status === 'on' ? 'on' : syncState.status === 'err' ? 'err' : ''}" data-sync-dot></span>
          <span style="font-size:14px;color:var(--text-muted)" data-sync-msg>${esc(syncState.message)}</span>
        </div>
        <div class="hint" data-sync-when style="margin-bottom:14px"></div>
        ${admin ? `<div class="hint" style="margin-bottom:13px">
          Your log syncs to the Brewlog server at <code>${esc(location.host)}</code>.
        </div>` : ''}
        <button class="btn-primary btn-block" data-sync-now>Sync now</button>
        <div class="hint" data-sbstatus style="margin-top:10px"></div>
      </div>
      </details>

      ${admin ? `
      <details class="fold" data-fold="render">
        <summary>
          <span>Bag photo rendering</span>
          <span class="fold-note">${img ? esc(PROVIDERS[img.provider]?.label || img.provider) : (GEMINI_PROXY ? 'Built in' : 'Off')}</span>
        </summary>
      <div class="glass card-pad">
        <div class="hint" style="margin-bottom:13px">
          ${GEMINI_PROXY
            ? `Rendering and label reading are built in through your account — nothing to
               set up. Adding a personal key below overrides the built-in one (for your
               own billing, or to use OpenAI instead).`
            : `Without a key, the bag photo is used as-is. Add your own key to re-render
               it as a studio product shot (a few cents per photo, billed to you).`}
        </div>
        <div class="field">
          <label for="s-prov">Provider</label>
          <select id="s-prov" data-prov>
            ${Object.entries(PROVIDERS).map(([k, v]) =>
              `<option value="${k}" ${img?.provider === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="s-model">Model</label>
          <input id="s-model" data-model list="s-models"
                 placeholder="${esc(PROVIDERS[img?.provider || 'gemini'].defaultModel)}"
                 value="${esc(img?.model || '')}">
          <datalist id="s-models">
            ${(PROVIDERS[img?.provider || 'gemini'].models || []).map(m =>
              `<option value="${esc(m)}"></option>`).join('')}
          </datalist>
          <div class="hint">Gemini image models, cheapest first:
            <code>gemini-3.1-flash-lite-image</code> (~$0.03/image),
            <code>gemini-3.1-flash-image</code> (~$0.05),
            <code>gemini-3-pro-image</code> (~$0.13).</div>
        </div>
        <div class="field">
          <label for="s-imgkey">API key</label>
          <input id="s-imgkey" data-imgkey type="password" placeholder="Paste your key" value="${esc(img?.key || '')}">
        </div>
        <div class="hint" style="margin-bottom:13px">
          Kept in this browser's local storage and sent only to the provider you pick.
          Anyone with access to this device can read it — use a key scoped to image generation.
        </div>
        <div style="display:flex;gap:9px">
          <button class="btn-primary" style="flex:1" data-save-img>Save key</button>
          ${img ? `<button class="btn-danger" data-clear-img>Remove</button>` : ''}
        </div>
      </div>
      </details>

      ` : ''}

      <details class="fold" open data-fold="yourdata">
      <summary><span>Your data</span></summary>
      <div class="glass card-pad">
        <div style="display:flex;gap:18px;margin-bottom:16px">
          <div><div class="k" style="font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--text-faint);font-weight:620">Beans</div>
            <div style="font-size:26px;font-weight:660">${beans.length}</div></div>
          <div><div class="k" style="font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--text-faint);font-weight:620">Cafés</div>
            <div style="font-size:26px;font-weight:660">${cafes.length}</div></div>
          <div style="flex:1"><div class="k" style="font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--text-faint);font-weight:620">Storage</div>
            <div style="font-size:26px;font-weight:660" data-usage>—</div></div>
        </div>
        <div class="stack">
          <button class="btn-block" data-export>Export backup (.json)</button>
          ${admin ? `<button class="btn-block" data-import>Import backup</button>
          <button class="btn-block" data-seed>Load sample data</button>` : ''}
        </div>
        <div class="hint" style="margin-top:10px">
          The backup carries every photo inside it — bag shots, the originals kept for
          re-cropping, and your brew pictures — so it can take a moment and the file is
          large.${admin ? ' Importing merges by entry: anything newer here is left alone.' : ''}
        </div>
        <input type="file" accept="application/json,.json" hidden data-importfile>
      </div>
      </details>

      <details class="fold" open data-fold="install">
      <summary><span>Install</span></summary>
      <div class="glass card-pad">
        <div class="hint">
          On iPhone: open this page in Safari, tap Share, then <strong>Add to Home Screen</strong>.
          It then runs full-screen with its own icon and works offline.
        </div>
      </div>
      </details>

      <div style="height:12px"></div>
      <div class="hint" style="text-align:center">Brewlog · local-first · v1.0</div>
    </div>
  </div>`);

  /* --- profile --- */
  view.querySelector('[data-saveprof]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const st = view.querySelector('[data-profstatus]');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Saving…';
    try {
      await saveMyProfile({
        display_name: view.querySelector('[data-name]').value.trim() || null,
        share_log: view.querySelector('[data-share]').checked,
      });
      st.textContent = view.querySelector('[data-share]').checked
        ? '✓ Saved. Other members can now see your entries.'
        : '✓ Saved. Your log is private.';
    } catch (err) {
      st.textContent = err.message || 'Could not save';
      // leave the switch as the user set it so a retry keeps their intent
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save profile';
    }
  });

  /* --- members (admins only) --- */
  /* The members list used to rely entirely on the app-wide 'brewlog:data'
     listener to redraw after a change -- but that listener deliberately
     skips #/settings (so an unrelated background sync can't stomp on a
     display name you're mid-typing there), which left a clicked
     Approve/Revoke/Remove button spinning forever: pullProfiles() had
     already succeeded, nothing ever redrew it back. Repaint just this
     block directly, in place, right after a change succeeds. */
  function repaintMembers(message) {
    const countEl = view.querySelector('[data-memberscount]');
    const listEl = view.querySelector('[data-members]');
    const statusEl = view.querySelector('[data-memberstatus]');
    if (countEl) {
      const p = pendingMembers();
      countEl.textContent = `Members${p.length ? ` · ${p.length} waiting` : ''}`;
    }
    if (listEl) listEl.innerHTML = allMembers().map(m => memberRow(m, me)).join('');
    if (statusEl && message !== undefined) statusEl.textContent = message;
  }

  view.querySelector('[data-members]')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-approve], [data-revoke], [data-remove]');
    if (!btn) return;
    const status = view.querySelector('[data-memberstatus]');

    if (btn.hasAttribute('data-remove')) {
      const id = btn.getAttribute('data-remove');
      const row = btn.closest('.member-row');
      const name = row?.querySelector('.nm')?.textContent || 'this member';
      const pending = row?.classList.contains('pending');
      const ok = await confirmSheet('Remove from the roster?',
        pending
          ? `${name} will need to sign in and ask again — this only rejects the current request.`
          : `${name} drops off the members list and can no longer sync or see anyone else's log. ` +
            'Anything they already shared stays put; they\'d start over as a new pending request ' +
            'if they signed back in.',
        'Remove');
      if (!ok) return;
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span>';
      try {
        await removeMember(id);
        repaintMembers('✓ Removed.');
        document.dispatchEvent(new CustomEvent('brewlog:data'));
      } catch (err) {
        status.textContent = err.message || 'Could not remove that member';
        btn.disabled = false;
        btn.textContent = 'Remove';
      }
      return;
    }

    const approving = btn.hasAttribute('data-approve');
    const id = btn.getAttribute(approving ? 'data-approve' : 'data-revoke');

    if (!approving) {
      const ok = await confirmSheet('Revoke access?',
        'They keep whatever is already on their device, but stop being able to sync or see anyone else\'s log.',
        'Revoke');
      if (!ok) return;
    }

    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>';
    try {
      await setMemberApproval(id, approving);
      repaintMembers(approving ? '✓ Approved.' : '✓ Access revoked.');
      // other open views (beans/cafes) may care that membership changed
      document.dispatchEvent(new CustomEvent('brewlog:data'));
    } catch (err) {
      status.textContent = err.message || 'Could not change that';
      btn.disabled = false;
      btn.textContent = approving ? 'Approve' : 'Revoke';
    }
  });

  /* --- account --- */
  const authStatus = view.querySelector('[data-authstatus]');
  view.querySelector('[data-signin]')?.addEventListener('click', async (e) => {
    if (!navigator.onLine) { authStatus.textContent = 'You are offline. Connect to sign in.'; return; }
    e.currentTarget.disabled = true;
    e.currentTarget.innerHTML = '<span class="spinner"></span>Opening sign-in…';
    await signIn();
  });

  view.querySelector('[data-signout]')?.addEventListener('click', async () => {
    if (await confirmSheet('Sign out?', 'Your beans and cafes stay on this device. Syncing stops until you sign back in.', 'Sign out')) {
      await signOut();   // leaves for Cloudflare's sign-out page
    }
  });

  /* --- sync --- */
  const sbStatus = view.querySelector('[data-sbstatus]');
  view.querySelector('[data-sync-now]').onclick = async () => {
    const ok = await sync();
    sbStatus.textContent = ok ? '✓ Synced.' : syncState.message;
  };

  /* --- image api --- */
  view.querySelector('[data-save-img]')?.addEventListener('click', () => {
    const prov = view.querySelector('[data-prov]').value;
    const key = view.querySelector('[data-imgkey]').value;
    const model = view.querySelector('[data-model]').value || PROVIDERS[prov].defaultModel;
    if (!key.trim()) { toast('Paste a key first'); return; }
    setImageAPIConfig(prov, key, model);
    markSettingsDirty();   // carried to your other devices once signed in
    toast('Key saved — “AI studio” now appears when you add a bag');
  });
  view.querySelector('[data-clear-img]')?.addEventListener('click', () => {
    clearImageAPIConfig();
    markSettingsDirty();
    toast('Key removed');
    location.reload();
  });
  view.querySelector('[data-prov]')?.addEventListener('change', (e) => {
    const p = PROVIDERS[e.target.value];
    view.querySelector('[data-model]').value = p.defaultModel;
    view.querySelector('#s-models').innerHTML =
      (p.models || []).map(m => `<option value="${esc(m)}"></option>`).join('');
  });

  /* --- data --- */
  const mb = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;

  view.querySelector('[data-export]').onclick = async (e) => {
    const btn = e.currentTarget;
    const label = btn.textContent;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Packing photos…';
    try {
      /* Photos dominate the time, so count those rather than showing a
         spinner that looks identical whether it is working or wedged. */
      const { blob, counts } = await exportBackup((done, total) => {
        btn.innerHTML = `<span class="spinner"></span>Packing photo ${done} of ${total}…`;
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `brewlog-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 20000);
      toast(`${counts.beans} bags, ${counts.brews} brews, ${counts.photos} photos · ${mb(blob.size)}`);
    } catch (err) {
      toast(err.message || 'Export failed');
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  };

  const importFile = view.querySelector('[data-importfile]');
  view.querySelector('[data-import]')?.addEventListener('click', () => importFile.click());
  importFile.onchange = async () => {
    const f = importFile.files?.[0];
    if (!f) return;
    const btn = view.querySelector('[data-import]');
    const label = btn.textContent;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Reading…';
    try {
      const counts = await importBackup(f, (done, total) => {
        btn.innerHTML = `<span class="spinner"></span>Restoring photo ${done} of ${total}…`;
      });
      const bits = [`${counts.rows} entr${counts.rows === 1 ? 'y' : 'ies'}`];
      if (counts.photos) bits.push(`${counts.photos} photo${counts.photos === 1 ? '' : 's'}`);
      if (counts.skipped) bits.push(`${counts.skipped} already newer here`);
      toast(`Restored ${bits.join(', ')}`);
      const k = counts.apiKey;
      if (k && await confirmSheet('Use the API key in this backup?',
          `It holds a ${PROVIDERS[k.provider].label} key ending “${k.key.slice(-4)}”. ` +
          'Only use it if this backup is your own: your bag photos would be sent ' +
          'with that key, and it would sync to your account.', 'Use this key')) {
        setImageAPIConfig(k.provider, k.key, k.model);
        markSettingsDirty();
      }
      setTimeout(() => { location.hash = '#/beans'; }, 900);
    } catch (err) {
      toast(err.message || 'Import failed');
    } finally {
      btn.disabled = false;
      btn.textContent = label;
      importFile.value = '';
    }
  };
  view.querySelector('[data-seed]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Building…';
    try {
      const n = await seedDemoData();
      toast(`Added ${n} sample bags and cafes`);
      setTimeout(() => { location.hash = '#/beans'; }, 700);
    } catch (err) {
      toast(err.message || 'Could not load samples');
      btn.disabled = false; btn.textContent = 'Load sample data';
    }
  });

  const pushMsg = view.querySelector('[data-push-msg]');
  const pushNote = view.querySelector('[data-push-note]');
  const [pOn, pTest, pOff] = ['on', 'test', 'off'].map(k => view.querySelector(`[data-push-${k}]`));
  const postsRow = view.querySelector('[data-push-posts-row]');
  const postsBox = view.querySelector('[data-push-posts]');
  const brewsRow = view.querySelector('[data-push-brews-row]');
  const brewsBox = view.querySelector('[data-push-brews]');
  const showPrefs = (p) => {
    postsBox.checked = !!p?.posts; brewsBox.checked = !!p?.brews;
    brewsRow.hidden = postsRow.hidden || !postsBox.checked;
  };
  for (const [box, key, onMsg, offMsg] of [
    [postsBox, 'posts', 'You’ll hear about new posts', 'No more new-post notifications'],
    [brewsBox, 'brews', 'Brews included', 'Brews left out']]) {
    box.addEventListener('change', async () => {
      const want = box.checked;
      box.disabled = true;
      try { showPrefs(await setPostsPref({ [key]: want })); toast(box.checked ? onMsg : offMsg); }
      catch (err) { box.checked = !want; toast(`Couldn’t change that: ${err.message}`); }
      box.disabled = false;
    });
  }
  async function paintPush(state) {
    state = state || await pushState().catch(() => 'unsupported');
    pOn.hidden = pTest.hidden = pOff.hidden = true;
    postsRow.hidden = state !== 'on';
    showPrefs(null);
    if (state === 'on') postsPref().then(showPrefs).catch(() => {});
    pushNote.textContent = state === 'on' ? 'On' : 'Off';
    if (state === 'unsupported') {
      pushMsg.textContent = standalone() ? 'This device can’t get notifications from Brewlog.'
        : /CriOS|FxiOS|EdgiOS/.test(navigator.userAgent)
          ? 'iPhone only sends notifications to Brewlog from your Home Screen. Open this page in Safari, tap Share → Add to Home Screen, then open Brewlog from the new icon and turn them on there. Safari is only needed for that step: you can keep using Chrome.'
          : 'To get notifications on an iPhone, add Brewlog to your Home Screen (Share → Add to Home Screen), open it from the new icon, and turn them on there.';
    } else if (state === 'denied') {
      pushMsg.textContent = 'Notifications are blocked for Brewlog. Allow them in this device’s settings, then come back.';
    } else if (state === 'on') {
      pushMsg.textContent = 'On for this device: you’ll hear when someone hearts or comments on something you logged.';
      pTest.hidden = pOff.hidden = false;
    } else {
      pushMsg.textContent = 'Get a notification on this device when someone hearts or comments on something you logged, and if you like, when someone posts.';
      pOn.hidden = false;
    }
  }
  paintPush();
  pOn.addEventListener('click', async () => {
    pOn.disabled = true;
    try { await paintPush(await enablePush()); } catch (err) { pushMsg.textContent = `Couldn’t turn them on: ${err.message}`; }
    pOn.disabled = false;
  });
  pOff.addEventListener('click', async () => { await paintPush(await disablePush()); toast('Notifications off'); });
  pTest.addEventListener('click', async () => {
    try { await testPush(); toast('Sent: it should arrive in a moment'); } catch (err) { toast(err.message); }
  });

  root.appendChild(view);

  if (navigator.storage?.estimate) {
    navigator.storage.estimate().then(({ usage }) => {
      const el = view.querySelector('[data-usage]');
      if (el && usage != null) el.textContent = `${(usage / 1048576).toFixed(1)} MB`;
    }).catch(() => {});
  }
}
