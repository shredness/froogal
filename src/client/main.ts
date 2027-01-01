import './styles.css';
import { RADII } from './osm.ts';
import { api, data, isRunner, online, problem, subscribe, sync } from './store.ts';
import { addLines, familyView, listView, lookedAtList, onRedraw, pricesView, searchZip, storesView } from './views.ts';

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;

type Tab = 'list' | 'prices' | 'stores' | 'family';
let tab: Tab = 'list';

// Links carry their token after #, so it never reaches server logs.
const LINK = /(invite|setup|recover)=([A-Za-z0-9_-]+)/;
const isLink = (hash: string) => /^#(invite|setup|recover)=/.test(hash);
let invite = isLink(location.hash) ? location.href : '';
if (invite) history.replaceState(null, '', location.pathname);

function render() {
  const signedIn = !!data.me;
  $('#join').hidden = signedIn;
  $('#app').hidden = !signedIn;
  if (!signedIn) return;

  // Prices and stores are the runner's.
  const runner = isRunner();
  if (!runner && (tab === 'prices' || tab === 'stores')) tab = 'list';
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav button')) {
    b.hidden = !runner && (b.dataset.tab === 'prices' || b.dataset.tab === 'stores');
  }
  $('#addForm').hidden = tab !== 'list';
  // Once shopping is done, what comes to mind is for the next list.
  $('#addNow').hidden = data.base.list.status === 'done';
  $('#zipForm').hidden = tab !== 'stores';
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav button')) {
    b.setAttribute('aria-current', String(b.dataset.tab === tab));
  }
  const views = { list: listView, prices: pricesView, stores: storesView, family: () => familyView(render) };
  $('#view').replaceChildren(...views[tab]());
  document.body.classList.toggle('wide-list', tab === 'list');
  keepAwake(runner && tab === 'list' && (data.base.list.status === 'final' || data.base.list.status === 'shopping'));
  status();
}

// While shopping, the list stays on screen instead of the phone locking.
let lock: { release(): Promise<void> } | null = null;
let wantAwake = false;
function keepAwake(on: boolean) {
  wantAwake = on && document.visibilityState === 'visible';
  const wl = (navigator as { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void>; addEventListener(t: string, f: () => void): void }> } }).wakeLock;
  if (!wl) return;
  if (wantAwake && !lock) {
    lock = { release: () => Promise.resolve() };
    wl.request('screen').then((l) => {
      lock = l;
      l.addEventListener('release', () => { if (lock === l) lock = null; });
      if (!wantAwake) void l.release();
    }, () => { lock = null; });
  } else if (!wantAwake && lock) {
    void lock.release();
    lock = null;
  }
}

function status() {
  const waiting = data.pending.length;
  $('#sync').textContent = problem
    ? problem
    : !online
      ? `Offline${waiting ? ` · ${waiting} to send` : ''}`
      : waiting ? 'Saving…' : 'Up to date';
}

$('#addForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const box = $<HTMLTextAreaElement>('#addBox');
  addLines(box.value, (e as SubmitEvent).submitter?.id === 'addNext');
  box.value = '';
});

const radius = $<HTMLSelectElement>('#radius');
radius.append(...RADII.map((miles) => new Option(`Under ${miles} miles`, String(miles))));
const saved = Number(localStorage.getItem('froogal-radius'));
radius.value = String(RADII.includes(saved) ? saved : 5);

$('#zipForm').addEventListener('submit', (e) => {
  e.preventDefault();
  localStorage.setItem('froogal-radius', radius.value);
  void searchZip($<HTMLInputElement>('#zip').value.trim(), Number(radius.value));
});

for (const b of document.querySelectorAll<HTMLButtonElement>('nav button')) {
  b.addEventListener('click', () => {
    tab = b.dataset.tab as Tab;
    if (tab === 'list') lookedAtList();
    render();
    scrollTo(0, 0);
  });
}

const linkBox = $<HTMLInputElement>('#inviteLink');

/** Ask only for what this kind of link or code needs. */
function askFor() {
  const value = linkBox.value.trim();
  const kind = value.match(LINK)?.[1] ?? (value.replace(/[^A-Za-z0-9]/g, '').length > 20 ? 'invite' : 'device');
  $('#pinField').hidden = kind !== 'invite';
  $('#nameField').hidden = kind !== 'setup';
}
linkBox.value = invite;
linkBox.addEventListener('input', askFor);
askFor();

$('#joinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = $('#joinError');
  error.textContent = '';
  const value = linkBox.value.trim();
  try {
    await api('/api/join', {
      token: value.match(LINK)?.[2] ?? value,
      name: $<HTMLInputElement>('#name').value,
      pin: $<HTMLInputElement>('#pin').value,
    });
    linkBox.value = invite = '';
    $<HTMLInputElement>('#pin').value = '';
    askFor();
    await sync();
    render();
  } catch (err) {
    error.textContent = err instanceof Error && err.name === 'Error' ? err.message : 'Joining needs a connection.';
  }
});

// An invite tapped while the app is already open only changes the #.
addEventListener('hashchange', () => {
  if (!isLink(location.hash)) return;
  linkBox.value = location.href;
  askFor();
  history.replaceState(null, '', location.pathname);
});

subscribe(render, status);
onRedraw(render);
lookedAtList();
render();
void sync();

addEventListener('online', () => void sync());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { void sync(); render(); }
});
setInterval(() => document.visibilityState === 'visible' && data.me && void sync(), 5000);

// A new version installs in the background while the old one stays on screen. Look for one whenever the
// app comes back into view, and switch as soon as nothing would be lost. Unsent changes are kept on the phone.
let outdated = false;
function switchVersion() {
  const typing = [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('form input, form textarea')].some((i) => i.offsetParent && i.value.trim());
  if (!outdated || typing || tab !== 'list' || document.querySelector('dialog')!.open) return;
  outdated = false;
  location.reload();
}
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const sw = navigator.serviceWorker;
  let first = !sw.controller; // the very first install has nothing to replace
  sw.addEventListener('controllerchange', () => {
    outdated = !first;
    first = false;
    switchVersion();
  });
  void sw.register('/sw.js').then((reg) => {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void reg.update().catch(() => {});
    });
  }).catch(() => {});
  setInterval(switchVersion, 5000);
}
