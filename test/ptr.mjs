/* Pull to refresh: the indicator shows partway, arms past the threshold,
   and hides again if you pull back before letting go. */
import { stack } from './lib/stack.mjs';

const t = await stack('ptr');
const { check } = t;
const { page } = await t.device('norm', { hash: '#/beans', share: false, context: { hasTouch: true } });

const r = await page.evaluate(() => {
  const mk = (type, y) => {
    const t = new Touch({ identifier: 1, target: document.body, clientX: 200, clientY: y });
    document.dispatchEvent(new TouchEvent(type, {
      touches: type === 'touchend' ? [] : [t], changedTouches: [t], bubbles: true,
    }));
  };
  mk('touchstart', 100);
  mk('touchmove', 180);
  const midShown = document.getElementById('ptr').classList.contains('show');
  mk('touchmove', 290);
  const armed = document.getElementById('ptr').classList.contains('armed');
  // do NOT fire touchend at armed distance or the page reloads mid-test
  mk('touchmove', 120);
  mk('touchend', 120);
  const hidden = !document.getElementById('ptr').classList.contains('show');
  return { midShown, armed, hidden };
});
check('the indicator shows partway through a pull', r.midShown, r);
check('and arms past the threshold', r.armed, r);
check('pulling back before letting go hides it', r.hidden, r);

await t.done();
