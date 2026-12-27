/** Drag a bookmark between the other bookmarks in Places. A press is still a click until it moves. */
import { samePath } from './model.js';

const FROM_PX = 6;

export function placesDrag(sidebar, { onDrop, onRelease }) {
  const doc = sidebar.ownerDocument;
  const win = doc.defaultView;
  let press = null;
  let marked = null;
  let swallow = false;

  function bookmarkAt(element) {
    const button = element?.closest('.files-place-bookmark');
    return button && sidebar.contains(button) ? button : null;
  }
  function targetAt(event) {
    const button = bookmarkAt(doc.elementFromPoint(event.clientX, event.clientY));
    if (!button || samePath(button._place.bookmark.path, press.item._place.bookmark.path)) return null;
    const rect = button.getBoundingClientRect();
    return { button, side: event.clientY < rect.top + rect.height / 2 ? 'before' : 'after' };
  }
  function mark(target) {
    if (marked?.button === target?.button && marked?.side === target?.side) return;
    marked?.button.classList.remove(`files-place-${marked.side}`);
    marked = target;
    marked?.button.classList.add(`files-place-${marked.side}`);
  }

  function finish(target = null) {
    if (!press) return;
    const done = press;
    press = null;
    mark(null);
    done.item.classList.remove('files-place-dragging');
    sidebar.classList.remove('files-places-dragging');
    if (sidebar.hasPointerCapture(done.pointer)) sidebar.releasePointerCapture(done.pointer);
    onRelease();
    if (target) onDrop(done.item._place.bookmark.path, target.button._place.bookmark.path, target.side);
  }

  win.addEventListener('pointerdown', event => {
    if (event.button === 0 && !press) swallow = false;
  }, true);
  sidebar.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.pointerType === 'touch' || press) return;
    const item = bookmarkAt(event.target);
    if (item) press = { item, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
  });
  win.addEventListener('pointermove', event => {
    if (press?.pointer !== event.pointerId) return;
    if (!(event.buttons & 1)) { finish(); return; }
    if (!press.moved) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < FROM_PX) return;
      press.moved = true;
      swallow = true;
      // Keep hearing the pointer even if it goes outside the list. The hit test still follows where it is.
      try { sidebar.setPointerCapture(press.pointer); } catch { /* released already */ }
      press.item.classList.add('files-place-dragging');
      sidebar.classList.add('files-places-dragging');
    }
    event.preventDefault();
    mark(targetAt(event));
  }, true);
  win.addEventListener('pointerup', event => {
    if (press?.pointer !== event.pointerId) return;
    finish(press.moved && event.button === 0 ? targetAt(event) : null);
  }, true);
  for (const name of ['pointercancel', 'lostpointercapture']) win.addEventListener(name, event => {
    if (press?.pointer === event.pointerId) finish();
  }, true);
  win.addEventListener('blur', () => finish());
  win.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !press) return;
    event.preventDefault();
    event.stopPropagation();
    swallow = true;
    finish();
  }, true);
  // The mouse's release after a drag can make a click, including one on the source after Escape.
  win.addEventListener('click', event => {
    if (!swallow || event.detail === 0) return;
    swallow = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  return { get pressed() { return press !== null; } };
}
