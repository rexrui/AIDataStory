// A single, non-animated sky; row feedback works equally for pointer and keyboard.
export function connectSky(container) {
  const points = [...document.querySelectorAll('.ix-point')];
  let current;
  function highlight(target) {
    const row = target?.closest?.('.ix-line');
    const active = row && points[row.dataset.point % points.length];
    if (current === active) return;
    current?.classList.remove('lit');
    active?.classList.add('lit');
    current = active;
  }
  container.addEventListener('pointerover', e => highlight(e.target));
  container.addEventListener('pointerleave', () => highlight(document.activeElement));
  container.addEventListener('focusin', e => highlight(e.target));
  container.addEventListener('focusout', e => highlight(e.relatedTarget));
}
