// An ABC test: several candidates for one thing, switched live in the app. The letters are in
// a window of their own, the ABC menu (abc-menu), when the app has abc_test.rs; nothing of the
// test shows in the app then. Without it they are a strip along the bottom of the app: pointing
// at a card plays it on a sample, clicking puts it in use. The choice survives restarts.
// Temporary in every app: it goes when a letter has won.
// Written in app-styles/src and copied into an app by `node sync.mjs` there: never edit
// a copy. How to start and end a test: app-styles/README.md, "ABC tests".
//
//   abcTest({
//     id: 'copy-2',                   storage key: a new one for every round
//     test: 'copy', round: 2,         as in the record (abc.mjs); without them: id, and 1
//     title: 'Copy effect',
//     options: [{ id, name, what, now, ... }],  A, B, C in this order; the first is the default.
//                                     what: one line that sets it apart, the menu shows it.
//                                     now: true on the look the app had before the test
//     use(option, { preview }) {},    put it in use; also called once at start. preview: only
//                                     pointed at in the menu, another one may follow at once
//     sample(tile, view, option) {},  optional: play it on the card's sample tile, drawing in view
//     card: { width: 84, height: 38 }, optional: narrowest card, height of its sample, in px
//     tryOut(option) {},              optional: show it in the app itself after a click
//     atStart: true,                  open whenever the app starts, also after a ×
//   Menu only:
//     moves: true,                    a movement or a sound: a click plays it, pointing does not
//     stage(on) {},                   optional: bring up what the test is about while a letter
//                                     is pointed at (true), and put it away again (false)
//   Strip only:
//     shrink: '#workspace',           optional: gives up the room, so nothing is covered
//     reopen: element,                optional: a button to open the strip goes after it
//     reopenClass: 'settings-action',
//   });
'use strict';

function abcTest({
  id, test = id, round = 1, title, options, use, sample, tryOut, moves = !!sample, stage,
  atStart = true, shrink, reopen, reopenClass = '', card: size = {},
}) {
  const key = `abc:${id}`;
  const byId = wanted => options.find(option => option.id === wanted);
  const chosen = () => byId(localStorage.getItem(key)) || options[0];
  if (window.__ABC_MENU__) return inMenu();

  const { width = 84, height = 38 } = size;
  // A constructed sheet, because a built app's CSP can refuse a <style> made by a script.
  const css = new CSSStyleSheet();
  css.replaceSync(`
    .abc-test {
      position: fixed; inset: auto 0 0 0; z-index: 20; box-sizing: border-box;
      display: flex; flex-direction: column; gap: 4px; padding: 4px 6px 6px;
      border-top: 1px solid var(--s-line-hover, rgba(255, 255, 255, 0.18));
      background: var(--s-panel, #111); color: var(--s-dim, #8b8b8b);
      font: 11px/18px "Segoe UI Variable", "Segoe UI", system-ui, sans-serif;
      user-select: none; -webkit-user-select: none;
    }
    .abc-test[hidden] { display: none; }
    .abc-test button { font: inherit; color: inherit; cursor: pointer; }
    .abc-head { display: flex; justify-content: space-between; }
    .abc-close {
      width: 22px; height: 18px; padding: 0; border: 0; border-radius: 3px;
      background: transparent; font-size: 14px; line-height: 1;
    }
    .abc-close:hover { background: var(--s-raised, #1f1f1f); color: var(--s-text, #ececec); }
    .abc-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(${width}px, 1fr)); gap: 4px; }
    .abc-card {
      min-width: 0; margin: 0; padding: 0; overflow: hidden; display: flex; flex-direction: column;
      border: 1px solid var(--s-line-soft, rgba(255, 255, 255, 0.08)); border-radius: 3px;
      background: transparent; text-align: left;
    }
    .abc-card:hover { color: var(--s-text, #ececec); }
    .abc-card.on { border-color: var(--accent-cyan, #2ed7d2); color: var(--s-text, #ececec); }
    .abc-view { position: relative; height: ${height}px; isolation: isolate; pointer-events: none; }
    /* A stand-in for a picture: a mark has to read on its light and its dark areas. */
    .abc-tile {
      position: absolute; inset: 0;
      background: linear-gradient(115deg, #2b3440 0 38%, #55616b 38% 62%, #a9a294 62% 100%);
    }
    .abc-name { position: relative; padding: 0 4px; overflow: hidden; line-height: 16px; text-overflow: ellipsis; white-space: nowrap; }
    .abc-name b { color: var(--accent-cyan, #2ed7d2); }
  `);
  document.adoptedStyleSheets.push(css);

  const make = (tag, className, text = '') => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    if (tag === 'button') node.type = 'button';
    return node;
  };

  const strip = make('section', 'abc-test');
  strip.setAttribute('aria-label', `ABC test: ${title}`);
  const head = make('div', 'abc-head', `ABC test: ${title}. ${sample ? 'Point to play, click to use' : 'Click to use'}`);
  const close = make('button', 'abc-close', '×');
  close.title = atStart ? 'Hide until the app restarts' : 'Hide';
  close.addEventListener('click', () => show(false));
  head.append(close);

  const cards = make('div', 'abc-cards');
  const play = (card, option) => {
    const view = card.querySelector('.abc-view');
    if (view) sample(view.firstElementChild, view, option);
  };
  options.forEach((option, index) => {
    const card = make('button', 'abc-card');
    card.dataset.option = option.id;
    if (sample) {
      const view = make('span', 'abc-view');
      view.append(make('span', 'abc-tile'));
      card.append(view);
      card.addEventListener('pointerenter', () => play(card, option));
    }
    const name = make('span', 'abc-name', ` ${option.name}`);
    name.prepend(make('b', '', String.fromCharCode(65 + index)));
    card.append(name);
    card.addEventListener('click', () => {
      localStorage.setItem(key, option.id);
      use(option, { preview: false });
      showChosen();
      play(card, option);
      tryOut?.(option);
    });
    cards.append(card);
  });
  strip.append(head, cards);
  document.body.append(strip);

  function showChosen() {
    for (const card of cards.children) {
      const on = card.dataset.option === chosen().id;
      card.classList.toggle('on', on);
      card.setAttribute('aria-pressed', String(on));
    }
  }

  // The room comes off the bottom of `shrink`, wherever its top is just now.
  const giver = shrink && document.querySelector(shrink);
  function fit() {
    if (!giver) return;
    const limit = strip.hidden ? ''
      : `calc(100vh - ${Math.round(giver.getBoundingClientRect().top)}px - ${strip.offsetHeight}px)`;
    if (giver.style.maxHeight !== limit) giver.style.maxHeight = limit;
  }
  if (giver) {
    new ResizeObserver(fit).observe(strip);
    // A top bar that is shown or hidden by a class on <body> moves the top.
    new MutationObserver(fit).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  function show(visible) {
    strip.hidden = !visible;
    fit();
  }

  if (reopen) {
    const button = make('button', reopenClass, `ABC test: ${title}`);
    button.addEventListener('click', () => show(true));
    reopen.after(button);
  }

  use(chosen(), { preview: false });
  showChosen();
  show(atStart);
  return { chosen, show };

  // abc_test.rs passes on what the menu says: { chosen, on, preview, play }. `play` counts the
  // clicks, so that the same letter can be played again.
  function inMenu() {
    const before = options.find(option => option.now);
    const offKey = `${key}:off`;
    let shown = null;
    let previewed = false;
    let played = null;
    let rest = 0;

    function put(option, preview) {
      if (preview !== previewed) stage?.(preview);
      if (option !== shown || preview !== previewed) use(option, { preview });
      shown = option;
      previewed = preview;
    }
    function follow(pick) {
      clearTimeout(rest);
      if (byId(pick.chosen)) localStorage.setItem(key, pick.chosen);
      if (before && pick.on === false) localStorage.setItem(offKey, '1'); else localStorage.removeItem(offKey);
      const kept = localStorage.getItem(offKey) ? before : chosen();
      const pointed = moves ? undefined : byId(pick.preview);
      put(pointed || kept, !!pointed);
      // The menu says again and again that a letter is pointed at. Silence means it is gone.
      if (pointed) rest = setTimeout(() => put(kept, false), 6000);
      const again = played !== null && pick.play > played;
      played = pick.play || 0;
      if (again) tryOut?.(kept);
    }

    window.abcTests ||= new Map();
    window.abcTests.set(id, follow);
    window.abcPick = (wanted, pick) => window.abcTests.get(wanted)?.(pick);
    put(localStorage.getItem(offKey) ? before : chosen(), false);
    window.__TAURI__.event.emit('abc-say', {
      id, test, round, title, moves, open: atStart, now: before?.id ?? null, chosen: chosen().id,
      options: options.map(option => ({ id: option.id, name: option.name, what: option.what || '' })),
    });
    return { chosen, show() {}, menu: true };
  }
}
