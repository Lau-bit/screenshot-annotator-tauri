// Optional motion, one switch per animation (⚙ → Animations). Written in
// app-styles/src and copied into each app by `node sync.mjs` there: never edit a
// copy. What only one app has lives beside its copy (stamp.js, mark-done.js,
// tile-motion.js, marks.js, board-motion.js, idea-board's js/motion.js).
// data-tooltips="off" on the script tag: this app shows no mouse tooltips.
//
// Everything runs through element.animate(): nothing is left behind in a class
// or a style, so the resting look is the stylesheet's alone, animations on or off.
//
// The animation (success) colour is picked here too, with cards in the style
// picker. The stylesheet writes it as var(--success…, #the-green). "Matched", the
// default, is a green as strong as the highlight (--status-ok, themes.js); "Green"
// sets nothing, so it is the look there always was; "Theme" is the highlight itself.
'use strict';

(() => {
  const { prefix, tooltips } = document.currentScript.dataset;
  // What a switch does, as a tooltip or, where there are none, for screen readers only.
  const explain = (button, text) => {
    if (!text) return;
    if (tooltips === 'off') button.setAttribute('aria-description', text);
    else button.title = text;
  };
  const storageKey = id => `${prefix}:anim:${id}`;
  // On until switched off. Read at play time, so the pop-outs follow the switch too.
  const isOn = id => localStorage.getItem(storageKey(id)) !== '0';

  const LEAD = 'cubic-bezier(0.16, 1, 0.3, 1)';
  const TRAIL = 'cubic-bezier(0.6, 0, 0.2, 1)';
  const SLIDE_MS = 300;
  // The feel every effect shares (the user, 2026-12-23): one firm press, then ink
  // that dries. Flat and short: no bounce, sparks, glow or rings.
  const PRESS_MS = 130;
  const DRY_MS = 950;

  // Nothing moves while the app puts its saved state on screen; see start().
  let live = false;

  // The sliding highlight is the control's own ::before, not an element: the
  // toolbar re-measures itself on every DOM change inside it. A constructed
  // sheet, because the built app's CSP refuses a <style> made by a script.
  const css = new CSSStyleSheet();
  css.replaceSync(`
    .segmented { position: relative; isolation: isolate; }
    .segmented::before {
      content: ''; position: absolute; z-index: -1; opacity: 0; pointer-events: none;
    }
    .motion-speck { position: absolute; border-radius: 50%; pointer-events: none; }

    /* One colour, in the same steps as the greens. */
    :root[data-success="matched"] { --success: var(--status-ok, #8fce7e); }
    :root[data-success="theme"] { --success: var(--accent-cyan); }
    :root[data-success] {
      --success-line: color-mix(in srgb, var(--success) 46%, #141414);
      --success-well: color-mix(in srgb, var(--success) 15%, #1a1a1a);
      --success-marker: color-mix(in srgb, var(--success) 68%, #161616);
      --success-fill: color-mix(in srgb, var(--success) 62%, #101010);
      --success-on-fill: color-mix(in srgb, var(--success) 6%, #ffffff);
      --success-hover: color-mix(in srgb, var(--success) 40%, #ffffff);
      --success-hover-line: color-mix(in srgb, var(--success) 60%, #141414);
      --success-hover-well: color-mix(in srgb, var(--success) 20%, #1a1a1a);
    }
  `);
  document.adoptedStyleSheets.push(css);

  // ------------------------------------------------------- the success colour
  const successKey = `${prefix}:successColour`;
  function applySuccess() {
    const kept = localStorage.getItem(successKey);
    const picked = ['green', 'theme'].includes(kept) ? kept : 'matched';
    if (picked === 'green') delete document.documentElement.dataset.success;
    else document.documentElement.dataset.success = picked;
    for (const card of document.querySelectorAll('.style-card[data-kind="success"]')) {
      const on = card.dataset.style === picked;
      card.classList.toggle('on', on);
      card.setAttribute('aria-checked', String(on));
    }
    window.dispatchEvent(new CustomEvent('successchange'));
  }
  applySuccess();
  // Every window of an app shares one localStorage, so the pop-outs follow.
  window.addEventListener('storage', event => { if (event.key === successKey) applySuccess(); });

  // For the scripted effects: the chosen colour, or the green they were made in.
  const colour = (token, green) =>
    getComputedStyle(document.documentElement).getPropertyValue(token).trim() || green;

  // It is a matter of taste like the styles, so it looks like one and sits among
  // them: cards of dots under Style. All but Green's follow the highlight.
  const steps = colour => [colour, ...[[68, '#161616'], [46, '#141414']]
    .map(([share, base]) => `color-mix(in srgb, ${colour} ${share}%, ${base})`)];
  const SUCCESS_CARDS = [
    {
      id: 'matched', name: 'Matched', note: '"Done" in a green as strong as the chosen highlight',
      dots: steps('var(--status-ok, #8fce7e)'),
    },
    {
      id: 'green', name: 'Green', note: '"Done" in the green it has always been',
      dots: ['#8fce7e', '#5f9a56', '#3f6b39'],
    },
    {
      id: 'theme', name: 'Theme', note: '"Done" in the main highlight colour of the chosen style',
      dots: steps('var(--accent-cyan)'),
    },
  ];

  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function mountSuccessCards() {
    const above = document.querySelector('#style-picker .style-link[data-kind="surface"]');
    if (!above) return;
    const grid = element('div', 'style-grid style-grid-success');
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', 'Animation colour');
    for (const { id, name, note, dots } of SUCCESS_CARDS) {
      const card = element('button', 'style-card style-success');
      card.type = 'button';
      explain(card, note);
      card.dataset.kind = 'success';
      card.dataset.style = id;
      card.setAttribute('role', 'menuitemradio');
      const view = element('span', 'style-view');
      for (const colour of dots) {
        const dot = element('i', 'style-dot');
        dot.style.background = colour;
        view.append(dot);
      }
      card.append(view, element('span', 'style-name', name));
      card.addEventListener('click', () => {
        localStorage.setItem(successKey, id);
        applySuccess();
      });
      grid.append(card);
    }
    above.after(element('div', 'style-label menu-label', 'Animation colour'), grid);
    applySuccess();
  }
  // themes.js fills the picker on this same event, and asked for it first.
  document.addEventListener('DOMContentLoaded', mountSuccessCards);

  // ------------------------------------------------------------ the selectors
  const running = new WeakMap();

  function labelLeft(button) {
    const text = [...button.childNodes].find(n => n.nodeType === 3 && n.data.trim());
    if (!text) return button.getBoundingClientRect().left;
    const range = document.createRange();
    range.selectNodeContents(text);
    return range.getBoundingClientRect().left;
  }

  function highlightOf(group, button) {
    const outer = group.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    const look = getComputedStyle(button);
    const left = box.left - outer.left - group.clientLeft;
    return {
      left,
      right: group.clientWidth - left - box.width,
      look: {
        top: `${box.top - outer.top - group.clientTop}px`,
        height: `${box.height}px`,
        backgroundColor: look.backgroundColor,
        boxShadow: look.boxShadow,
        borderRadius: look.borderRadius,
      },
    };
  }

  function measure(group) {
    const active = group.querySelector('button.active');
    const from = active && highlightOf(group, active);
    // Switched again mid-slide: carry on from where the highlight is now.
    if (from && running.get(group)?.some(a => a.playState === 'running')) {
      const now = getComputedStyle(group, '::before');
      from.left = parseFloat(now.left);
      from.right = parseFloat(now.right);
    }
    const labels = [...group.querySelectorAll('button')].map(b => [b, labelLeft(b)]);
    return { active, from, labels };
  }

  function slideHighlight(group, before) {
    const active = group.querySelector('button.active');
    if (active === before.active) return;
    running.get(group)?.forEach(animation => animation.cancel());
    const animations = [];
    const play = (element, frames, options = {}) => {
      animations.push(element.animate(frames, { duration: SLIDE_MS, easing: LEAD, ...options }));
    };
    const highlight = (frames, options) => play(group, frames, { pseudoElement: '::before', ...options });
    const px = value => `${value}px`;

    const to = active && highlightOf(group, active);
    const { look } = to || before.from;
    if (to && before.from) {
      // The front edge goes first and the back edge catches up.
      const rightward = to.left > before.from.left;
      highlight({ left: [px(before.from.left), px(to.left)] }, { easing: rightward ? TRAIL : LEAD });
      highlight({ right: [px(before.from.right), px(to.right)] }, { easing: rightward ? LEAD : TRAIL });
      highlight([{ opacity: 1, ...look }, { opacity: 1, ...look }]);
    } else {
      // Lit from nothing, or put out (the panes toggle): grow or shrink in place.
      const box = to || before.from;
      const wide = { ...look, left: px(box.left), right: px(box.right), opacity: 1 };
      const thin = { ...look, left: px(box.left + 10), right: px(box.right + 10), opacity: 0 };
      highlight(to ? [thin, wide] : [wide, thin], { duration: 200 });
    }

    if (active) {
      const bare = { backgroundColor: 'transparent', boxShadow: 'none' };
      play(active, [bare, bare]);
      const dot = getComputedStyle(active, '::before').content;
      if (dot !== 'none' && dot !== 'normal') {
        play(active, { opacity: [0, 1] }, { pseudoElement: '::before' });
      }
    }
    // The "●" of a pill switch moves the words beside it; glide them over.
    for (const [button, left] of before.labels) {
      const shift = left - labelLeft(button);
      if (Math.abs(shift) > 0.5) play(button, { transform: [`translateX(${shift}px)`, 'none'] });
    }
    running.set(group, animations);
  }

  // Run `mutate`, which moves .active among `buttons`, and slide the highlight.
  function segments(buttons, mutate) {
    const groups = new Set();
    if (live && isOn('selectors')) {
      for (const button of buttons) {
        const group = button.closest('.segmented');
        if (group?.offsetParent) groups.add(group);
      }
    }
    const before = [...groups].map(group => [group, measure(group)]);
    mutate();
    for (const [group, state] of before) slideHighlight(group, state);
  }

  // What a selector switched to comes in from that side: 1 = right, -1 = left.
  const sliding = new WeakMap();
  function slide(element, direction) {
    if (!live || !element || !direction || !isOn('selectors')) return;
    sliding.get(element)?.cancel();
    const x = 22 * Math.sign(direction);
    sliding.set(element, element.animate([
      // Clipped on the right, or it would lie over a panel standing beside it.
      { opacity: 0, transform: `translateX(${x}px)`, clipPath: `inset(0 ${Math.max(x, 0)}px 0 0)` },
      { opacity: 1, transform: 'none', clipPath: 'inset(0 0 0 0)' },
    ], { duration: 240, easing: LEAD }));
  }

  // --------------------------------------------------------------- the pieces
  // Specks thrown outward from a box's edge. `box` is in `host`'s coordinates.
  function specks(host, box, colour, { count = 8, reach = 18, size = 3, delay = 0, duration = 420 } = {}) {
    const middle = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    return Array.from({ length: count }, (_, i) => {
      const turn = ((i + Math.random() * 0.7) / count) * Math.PI * 2;
      const [dx, dy] = [Math.cos(turn), Math.sin(turn)];
      const toEdge = Math.min(
        box.width / 2 / Math.max(Math.abs(dx), 0.001),
        box.height / 2 / Math.max(Math.abs(dy), 0.001),
      );
      const across = size * (0.6 + Math.random() * 0.8);
      const far = reach * (0.55 + Math.random() * 0.6);
      const speck = document.createElement('i');
      speck.className = 'motion-speck';
      Object.assign(speck.style, {
        left: `${middle.x + dx * toEdge - across / 2}px`,
        top: `${middle.y + dy * toEdge - across / 2}px`,
        width: `${across}px`,
        height: `${across}px`,
        background: colour,
        opacity: 0,
      });
      host.append(speck);
      const animation = speck.animate([
        { opacity: 0.95, transform: 'none' },
        { opacity: 0, transform: `translate(${dx * far}px, ${dy * far}px) scale(0.3)` },
      ], { duration, delay, easing: 'cubic-bezier(0.1, 0.7, 0.3, 1)' });
      animation.onfinish = () => speck.remove();
      return speck;
    });
  }

  const ink = () => colour('--success', '#8fce7e');

  // Gives under a press and comes back. `scale` on its own, so that a slide
  // running on the same element (`translate`) is left alone.
  const press = (element, depth = 0.97) => element.animate(
    { scale: ['1', String(depth), '1'] }, { duration: PRESS_MS * 1.6, easing: 'ease-out' });

  // ------------------------------------------------------------- the switches
  function menu(host, items, className = '') {
    for (const { id, label, title } of items) {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = `btn-anim-${id}`;
      if (className) button.className = className;
      explain(button, title);
      button.setAttribute('role', 'menuitemcheckbox');
      const show = () => {
        const on = isOn(id);
        button.textContent = `${label}: ${on ? 'On' : 'Off'}`;
        button.classList.toggle('active', on);
        button.setAttribute('aria-checked', String(on));
      };
      button.addEventListener('click', () => {
        localStorage.setItem(storageKey(id), isOn(id) ? '0' : '1');
        show();
      });
      show();
      host.append(button);
    }
  }

  window.motion = {
    isOn, menu, segments, slide, specks, colour, ink, press, PRESS_MS, DRY_MS, LEAD,
    start: () => { live = true; },
  };
})();
