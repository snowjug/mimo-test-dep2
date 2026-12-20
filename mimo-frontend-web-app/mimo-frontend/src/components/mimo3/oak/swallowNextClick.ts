/** Stops the click a browser may send right after a touch, so a tap never falls through to the screen below. */
export function swallowNextClick() {
  const swallow = (ev: Event) => {
    ev.stopPropagation();
    ev.preventDefault();
    done();
  };
  const timer = window.setTimeout(() => done(), 700);
  const done = () => {
    window.clearTimeout(timer);
    window.removeEventListener('click', swallow, true);
  };
  window.addEventListener('click', swallow, true);
}
