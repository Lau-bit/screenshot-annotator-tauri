// Motion on the picture (⚙ → Animations): a shutter when it is copied, a finished
// shape that settles to its thickness, a flash where undo or redo changed something,
// a ring as wide as the eraser or highlighter, and a check on the tab of a saved
// image. The feel and the switches are animations.js's. What lies on the picture is
// in elements over the canvases, so it can never end up in a copy, a save or an undo
// step; all but the ring are in the image's own pixels and zoom and turn with it.
'use strict';

const marks = (() => {
  const SETTLE_MS = 170;
  const NS = 'http://www.w3.org/2000/svg';
  let shutterNow = null;
  let shapeNow = null;
  let flashNow = null;
  const rings = new WeakMap(); // pane -> its ring

  // `rect`: what was copied, in image pixels. False when switched off.
  function shutter(wrapper, rect, zoom) {
    shutterNow?.remove();
    if (!motion.isOn('shutter') || !rect || !zoom) return false;
    const px = n => `${n / zoom}px`; // a length on screen
    const reach = Math.min(14, Math.min(rect.w, rect.h) * zoom * 0.08);
    const box = document.createElement('div');
    box.className = 'shutter-mark';
    box.setAttribute('aria-hidden', 'true');
    Object.assign(box.style, {
      left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px`,
    });
    const frame = document.createElement('div');
    Object.assign(frame.style, {
      inset: 0, border: `${px(3)} solid ${motion.ink()}`,
      boxShadow: `0 0 0 ${px(reach * 2)} rgba(0, 0, 0, 0.6)`, // the blades
    });
    box.append(frame);
    wrapper.append(box);
    shutterNow = box;
    frame.animate({ inset: ['0', px(reach), '0'] }, { duration: motion.PRESS_MS * 2, easing: 'ease-in-out' });
    box.animate([
      { offset: 0, opacity: 1 }, { offset: 0.35, opacity: 1, easing: 'ease-in-out' }, { offset: 1, opacity: 0 },
    ], { duration: motion.DRY_MS }).onfinish = () => box.remove();
    return true;
  }

  // `shape`: { tag, attrs } as drawn, already on the canvas at its final width.
  function settle(wrapper, canvas, { tag, attrs }, { colour, width, zoom }) {
    stop();
    if (!motion.isOn('settle')) return;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'settle-mark');
    svg.setAttribute('width', canvas.width);
    svg.setAttribute('height', canvas.height);
    svg.setAttribute('aria-hidden', 'true');
    const node = document.createElementNS(NS, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    node.setAttribute('stroke', colour);
    svg.append(node);
    wrapper.append(svg);
    shapeNow = svg;
    // At least 3 px more on screen, or a thin line on a large picture shows nothing.
    const thick = width + Math.max(width * 0.6, 3 / zoom);
    node.animate({ strokeWidth: [`${thick}px`, `${width}px`] },
      { duration: SETTLE_MS, easing: 'ease-out' }).onfinish = () => svg.remove();
  }
  // `rect`: what an undo or redo changed, in image pixels. False when switched off.
  function flash(wrapper, rect, zoom) {
    flashNow?.remove();
    flashNow = null;
    if (!motion.isOn('undo') || !rect || !zoom) return false;
    const pad = 5 / zoom; // a little air, or the frame would lie on a thin line
    const box = document.createElement('div');
    box.className = 'flash-mark';
    box.setAttribute('aria-hidden', 'true');
    Object.assign(box.style, {
      left: `${rect.x - pad}px`, top: `${rect.y - pad}px`,
      width: `${rect.w + pad * 2}px`, height: `${rect.h + pad * 2}px`,
      border: `${2 / zoom}px solid ${motion.ink()}`,
      background: `color-mix(in srgb, ${motion.ink()} 22%, transparent)`,
    });
    wrapper.append(box);
    flashNow = box;
    box.animate([
      { offset: 0, opacity: 1 }, { offset: 0.2, opacity: 1, easing: 'ease-out' }, { offset: 1, opacity: 0 },
    ], { duration: motion.DRY_MS * 0.75 }).onfinish = () => box.remove();
    return true;
  }

  // `at`: the pointer in the pane, or null when it is not on the picture; `size`: the
  // width on screen of what the tool covers, 0 for a tool that needs no ring.
  function ring(pane, at, size) {
    let node = rings.get(pane);
    if (!at || !size || !motion.isOn('ring')) {
      if (node) node.hidden = true;
      return;
    }
    if (!node) {
      node = document.createElement('div');
      node.className = 'size-ring';
      node.setAttribute('aria-hidden', 'true');
      pane.append(node);
      rings.set(pane, node);
    }
    node.hidden = false;
    node.style.width = node.style.height = `${size}px`;
    node.style.transform = `translate(${at.x - size / 2}px, ${at.y - size / 2}px)`;
  }

  // A check in place of the tab's number. The caller keeps the element it returns and
  // puts it back when the tabs are drawn anew: the animation goes on where it was.
  function check(name, done) {
    if (!motion.isOn('saved')) return null;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'save-mark');
    svg.setAttribute('viewBox', '0 0 12 12');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M2 6.5 5 9.3 10 3');
    path.setAttribute('stroke', motion.ink());
    svg.append(path);
    name.append(svg);
    motion.press(svg, 0.7);
    svg.animate([
      { offset: 0, opacity: 1 }, { offset: 0.6, opacity: 1, easing: 'ease-in-out' }, { offset: 1, opacity: 0 },
    ], { duration: motion.DRY_MS * 1.3 }).onfinish = () => { svg.remove(); done(svg); };
    return svg;
  }

  // The shape was undone, or another picture took its place.
  function stop() {
    shapeNow?.remove();
    shapeNow = null;
  }
  function clear() {
    stop();
    shutterNow?.remove();
    shutterNow = null;
    flashNow?.remove();
    flashNow = null;
  }

  return { shutter, settle, flash, ring, check, stop, clear };
})();
