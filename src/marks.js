// Motion on the picture (⚙ → Animations): a shutter when it is copied, and a
// finished shape that settles to its thickness. The feel and the switches are
// animations.js's. All of it lies in elements over the canvases, in the image's
// own pixels, so it zooms and turns with the picture and can never end up in a
// copy, a save or an undo step.
'use strict';

const marks = (() => {
  const SETTLE_MS = 170;
  const NS = 'http://www.w3.org/2000/svg';
  let shutterNow = null;
  let shapeNow = null;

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
  // The shape was undone, or another picture took its place.
  function stop() {
    shapeNow?.remove();
    shapeNow = null;
  }
  function clear() {
    stop();
    shutterNow?.remove();
    shutterNow = null;
  }

  return { shutter, settle, stop, clear };
})();
