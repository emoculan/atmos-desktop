/** Places can refresh mid-press, and the drives below them aren't drop targets. */
export function guardPlaceDrag(sidebar, drag) {
  const doc = sidebar.ownerDocument;
  const selector = '.files-place[data-place]';
  sidebar.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    const item = event.target.closest(selector);
    if (!item) return;
    // Two GTK entries for the same path have just one preference key.
    if (event.pointerType === 'touch' || [...sidebar.querySelectorAll(selector)].some(other =>
      other !== item && other.dataset.place === item.dataset.place)) event.stopImmediatePropagation();
  }, true);
  sidebar.addEventListener('pointerup', event => {
    if (!drag.dragging) return;
    const target = doc.elementFromPoint(event.clientX, event.clientY)?.closest(selector);
    if (!target || !sidebar.contains(target)) drag.cancel(event.pointerId);
  }, true);
  sidebar.addEventListener('lostpointercapture', event => drag.cancel(event.pointerId));
  doc.defaultView.addEventListener('blur', () => drag.cancel());
}
