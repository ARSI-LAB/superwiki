import assert from 'node:assert/strict';

// Record start events, including pseudo-elements, so a fast animation can't
// finish between Playwright's click and an assertion.
export async function expectMotion(trigger, selector, name, key = 'Enter') {
  const page = trigger.page();
  await page.evaluate(
    ({ selector, name }) => {
      window.motionSeen = false;
      const handle = (event) => {
        if (!event.target.matches(selector) || (event.animationName ?? event.propertyName) !== name) return;
        window.motionSeen = true;
        document.removeEventListener('animationstart', handle, true);
        document.removeEventListener('transitionrun', handle, true);
      };
      document.addEventListener('animationstart', handle, true);
      document.addEventListener('transitionrun', handle, true);
    },
    { selector, name },
  );
  // Let the previous popover or panel finish releasing focus before the next key.
  await trigger.focus();
  await page.waitForFunction(
    () =>
      document
        .getAnimations()
        .every((a) => a.effect?.getTiming().iterations === Infinity || a.playState !== 'running'),
    undefined,
    { timeout: 5000 },
  );
  await trigger.press(key);
  await page
    .waitForFunction(() => window.motionSeen, undefined, { timeout: 3000 })
    .catch(() => {
      assert.fail(selector + ' 没有触发 ' + name);
    });
}
