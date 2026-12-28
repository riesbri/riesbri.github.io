const dialog = document.querySelector('#project');
const body = document.querySelector('#project-body');
const cards = [...document.querySelectorAll('[data-project]')];

// Marks the last input as touch, so that a tap leaves no hover or focus styles behind.
const setTouch = touch => document.documentElement.classList.toggle('touch', touch);
addEventListener('pointerdown', event => setTouch(event.pointerType === 'touch'), true);
addEventListener('touchstart', () => setTouch(true), { capture: true, passive: true });
addEventListener('keydown', () => setTouch(false), true);

function openProject(card) {
  const link = card.querySelector('.title a');
  document.querySelector('#project-name').textContent = card.dataset.title || link.textContent;
  const template = document.getElementById(card.dataset.project);
  if (!template) return;
  body.replaceChildren(template.content.cloneNode(true));
  if (!dialog.open) {
    link.focus({ preventScroll: true }); // focus returns here when the dialog closes
    dialog.showModal();
  }
  dialog.scrollTop = 0;
  playScene(body.querySelector('.scene'));
}

// Each cue in the SVG is a motion name, start time and duration (milliseconds).
const slide = (x, y) => ({ transform: [`translate(${x}px, ${y}px)`, 'translate(0, 0)'] });
const grow = { transform: ['scaleX(0)', 'scaleX(1)'] };
const motions = {
  pop: [{ opacity: [0, 1, 1], transform: ['scale(.65)', 'scale(1.06)', 'scale(1)'] }],
  rise: [{ ...slide(0, 22), opacity: [0, 1] }],
  vanish: [{ opacity: [1, 0] }],
  appear: [{ opacity: [0, 1] }],
  flash: [{ opacity: [0, 1, 1, 0], offset: [0, .15, .85, 1] }],
  paint: [{ clipPath: ['inset(0 0 0 100%)', 'inset(0)'] }],
  send: [{ transform: ['none', 'translate(var(--x), var(--y))'] }, 'ease-in-out'],
  tobag: [{ transform: ['none', 'translate(20px, -45px) scale(.7)', 'translate(56px, -78px) scale(.12)'] }, 'ease-in-out'],
  blink: [{ transform: ['scaleY(1)', 'scaleY(0)', 'scaleY(1)', 'scaleY(1)', 'scaleY(0)', 'scaleY(1)'], offset: [0, .04, .08, .92, .96, 1] }, 'linear'],
  // Hidden until it starts: Safari paints a dot at the start of an undrawn line.
  draw: [[{ strokeDashoffset: 1, opacity: 0 }, { opacity: 1, offset: .01 }, { strokeDashoffset: 0, opacity: 1 }]],
  wipe: [grow],
  drive: [slide(-420, 0)],
  spin: [{ transform: ['rotate(-860deg)', 'rotate(0)'] }],
  settle: [{ transform: ['translateY(0)', 'translateY(6px)', 'translateY(-2px)', 'translateY(0)'] }],
  language: [slide(-68, 0)],
  sail: [slide(-83, 0)],
  stamp: [{ opacity: [0, 1, 1], transform: ['scale(1.55)', 'scale(.94)', 'scale(1)'] }],
  type: [{ clipPath: ['inset(0 100% 0 0)', 'inset(0)'] }, 'steps(20)'],
  caret: [slide(-252, 0), 'steps(20)'],
  score: [grow, 'steps(12)'],
  tools: [grow, 'steps(4)'],
  inspect: [{
    transform: ['translate(-210px, 145px) scale(.7)', 'translate(-115px, 145px)', 'none'],
    opacity: [0, 1, 1]
  }, 'ease-in-out'],
  scan: [{ transform: ['translateY(0)', 'translateY(140px)'], opacity: [0, 1, 1, 0] }, 'linear']
};

function playScene(scene) {
  if (!scene) return;
  const player = document.getElementById('player').content.firstElementChild.cloneNode(true);
  scene.replaceWith(player);
  player.prepend(scene);
  const button = player.querySelector('button');
  const animations = [];
  let end = 0;
  for (const element of scene.querySelectorAll('[data-cue]')) {
    const [motion, start, length] = element.dataset.cue.split(' ');
    const delay = Number(start), duration = Number(length);
    const spec = motions[motion];
    if (!spec || !Number.isFinite(delay) || !Number.isFinite(duration)) continue;
    const [frames, easing = 'ease-out'] = spec;
    end = Math.max(end, delay + duration);
    animations.push(element.animate(frames, { delay, duration, easing, fill: 'both' }));
  }
  const track = player.querySelector('.track div').animate(grow, { duration: end + 350, fill: 'both' });
  animations.push(track);

  function setAction(action) {
    button.dataset.action = action;
    button.setAttribute('aria-label', `${action[0].toUpperCase()}${action.slice(1)} animation`);
  }
  track.onfinish = () => {
    if (track.playState === 'finished') setAction('replay');
  };
  button.onclick = () => {
    const action = button.dataset.action;
    for (const animation of animations) {
      if (action === 'pause' && animation.playState === 'running') animation.pause();
      if (action === 'play' && animation.playState === 'paused') animation.play();
      if (action === 'replay') animation.play();
    }
    setAction(action === 'pause' ? 'play' : 'pause');
  };
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    for (const animation of animations) animation.finish();
    setAction('replay');
  } else setAction('pause');
}

// Each project has its own address, such as #askhr, that can be shared.
function openFromAddress() {
  const card = cards.find(card => '#' + card.dataset.project === location.hash);
  if (card) openProject(card);
  else if (dialog.open) dialog.close();
}

for (const card of cards) {
  card.querySelector('.title a').addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const hash = '#' + card.dataset.project;
    if (location.hash !== hash) history.pushState({ project: card.dataset.project }, '', hash);
    openProject(card);
  });
}

dialog.addEventListener('close', () => {
  body.replaceChildren();
  if (!cards.some(card => '#' + card.dataset.project === location.hash)) return;
  // A project opened from the page has its own history entry, so Back closes it.
  // A shared #project link has no such entry; just clear the hash instead of leaving the page.
  if (history.state?.project && '#' + history.state.project === location.hash) history.back();
  else history.replaceState(null, '', location.pathname + location.search);
});
window.addEventListener('hashchange', openFromAddress);
openFromAddress();

dialog.addEventListener('click', event => {
  if (event.target !== dialog) return;
  const {left, right, top, bottom} = dialog.getBoundingClientRect();
  if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
});

const email = document.querySelector('.address a');
const statusMessage = document.querySelector('#copy-status');
let resetStatus;
document.querySelector('#copy-email').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(email.textContent.trim());
    statusMessage.textContent = 'Email copied';
  } catch {
    const selection = window.getSelection();
    const range = document.createRange();
    range.setStart(email.firstChild, 0);
    range.setEnd(email.firstChild, email.textContent.trim().length);
    selection.removeAllRanges();
    selection.addRange(range);
    statusMessage.textContent = 'Address selected. Use Copy.';
  }
  clearTimeout(resetStatus);
  resetStatus = setTimeout(() => { statusMessage.textContent = ''; }, 3000);
});

// Show the current star count. The number in the HTML stays if GitHub can't be reached.
async function updateStars() {
  try {
    const response = await fetch('https://api.github.com/repos/riesbri/dshline', { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return;
    const { stargazers_count: count } = await response.json();
    if (!Number.isInteger(count)) return;
    const label = `${count} ${count === 1 ? 'star' : 'stars'}`;
    // The project details live in a template, and in the dialog too while it is open.
    for (const root of [document, document.getElementById('dshline').content]) {
      for (const stars of root.querySelectorAll('.stars')) {
        stars.textContent = `★ ${count}`;
        if (stars.hasAttribute('aria-label')) stars.setAttribute('aria-label', label);
        stars.closest('a[aria-label]')?.setAttribute('aria-label', `dshline ${label}, on GitHub, 10,000+ npm downloads`);
      }
    }
  } catch { /* keep the saved number */ }
}
updateStars();
