/* Admin rights and member approval, from the app's side, on the real test
   stack. Getting past Cloudflare Access is the approval now, so new members
   start approved; an admin can still revoke and re-approve, and a revoked
   account gets the waiting screen. run-browser.sh makes admin.admin@… the
   admin (ADMIN_EMAIL), so no other test's people have admin rights. */
import { stack } from './lib/stack.mjs';

const t = await stack('admin');
const { check } = t;

const bean = (id, name) => ({
  id, name, roaster: 'R', origin: 'Kenya', brew_method: 'Espresso',
  flavor_notes: [], ratings: { aromatics: 3, acidity: 3, sweetness: 3, aftertaste: 3, body: 3 },
  overall: 4, notes: '', image_url: '', deleted: false,
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
});
const scope = () => { try { localStorage.setItem('brewlog.scope.beans', '1'); } catch {} };

// the people: an admin, a plain member (norm), and micah whose bag it is
const ADMIN = await t.idOf('admin');
const MEMBER = await t.idOf('micah');
const NEW = await t.idOf('newcomer');
await t.device('micah', { name: 'Micah', share: true });
await t.rows('micah', 'beans', [bean('ad-theirs', 'Their Bag')]);

/* ---- 1. a plain member cannot touch someone else's entry ------------ */
let { page } = await t.device('norm', { hash: '#/bean/ad-theirs', init: scope });
check('a member sees a shared entry as read only',
  /read only/i.test(await page.textContent('.read-only-note').catch(() => '')),
  await page.textContent('.read-only-note').catch(() => 'no note'));
check('no edit button for a member', !(await page.$('[data-edit]')), 'edit shown');
check('no delete button for a member', !(await page.$('[data-del]')), 'delete shown');
await t.go(page, '#/bean/ad-theirs/edit', 2000);
check('a member is bounced out of the editor', !/\/edit$/.test(page.url()), page.url());
await t.go(page, '#/settings', 2000);
check('no member list for a non-admin', !(await page.$('[data-members]')), 'shown');
// and the server agrees, whatever the page shows
const sneak = await t.api('norm', 'POST', '/rest/v1/beans', [{ ...bean('ad-theirs', 'Hijacked') }]);
check('the server refuses a member writing someone else’s row', sneak.status >= 400, sneak);

/* ---- 2. an admin can correct anyone's entry ------------------------- */
({ page } = await t.device('admin', { hash: '#/bean/ad-theirs', init: scope }));
check('an admin gets an edit button on a shared entry', !!(await page.$('[data-edit]')), 'missing');
check('the banner says it is an admin edit, not read-only',
  /as an admin/i.test(await page.textContent('.read-only-note').catch(() => '')),
  await page.textContent('.read-only-note').catch(() => ''));

await t.go(page, '#/bean/ad-theirs/edit', 2500);
check('an admin reaches the editor', /\/edit$/.test(page.url()), page.url());
await page.fill('[data-f="name"]', 'Corrected By Admin');
await page.click('[data-save]');
await page.waitForTimeout(3000);

const row = ((await t.api('micah', 'GET', '/rest/v1/beans')).body || []).find(r => r.id === 'ad-theirs');
check('the admin edit reaches the server', row?.name === 'Corrected By Admin', row?.name);
/* The row must stay theirs. Stamping the editor as owner would silently
   move the entry into the admin's own log. */
check('the entry still belongs to its owner', row?.user_id === MEMBER, row?.user_id);

/* ---- 3. revoking and re-approving a member -------------------------- */
await t.device('newcomer', { name: 'Newcomer' });
await t.go(page, '#/settings', 2500);
check('the admin sees the member list', !!(await page.$('[data-members]')), 'missing');
check('an approved member has a Revoke button', !!(await page.$(`[data-revoke="${NEW}"]`)), 'missing');
check('the admin cannot revoke themselves', !(await page.$(`[data-revoke="${ADMIN}"]`)), 'shown');

const approvedOf = async (id) => ((await t.api('admin', 'GET', '/rest/v1/profiles')).body || []).find(p => p.user_id === id)?.approved;
await page.click(`[data-revoke="${NEW}"]`);
await page.waitForTimeout(800);
await page.click('.sheet [data-ok], .sheet .btn-danger, .sheet .btn-primary').catch(() => {});
await page.waitForTimeout(2500);
check('revoking reaches the server', !(await approvedOf(NEW)), await approvedOf(NEW));
check('the waiting count is shown', /1 waiting/.test(await page.textContent('[data-memberscount]')),
  await page.textContent('[data-memberscount]'));
check('and the revoked member now has Approve', !!(await page.$(`[data-approve="${NEW}"]`)), 'missing');

/* ---- 4. the revoked member's own view ------------------------------- */
const them = await t.device('newcomer', { setup: false, hash: '#/beans' });
await them.page.waitForTimeout(2000);
check('a revoked account is told it is waiting',
  !!(await them.page.$('[data-recheck]')), await them.page.textContent('h1').catch(() => ''));
check('and gets no tab bar', await them.page.$eval('#tabbar', e => e.hidden) === true, 'visible');
check('and no bean list leaks through', !(await them.page.$('.bean-card')), 'cards shown');

// approve again; Check again lets them in
await page.click(`[data-approve="${NEW}"]`);
await page.waitForTimeout(2500);
check('approving reaches the server', !!(await approvedOf(NEW)), await approvedOf(NEW));
await them.page.click('[data-recheck]');
await them.page.waitForTimeout(3000);
check('Check again lets them in', !(await them.page.$('[data-recheck]')), them.page.url());

await t.done();
