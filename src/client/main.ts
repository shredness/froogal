import './styles.css';
import { api, data, online, problem, subscribe, sync } from './store.ts';
import { addLines, familyView, listView, onRedraw, pricesView, searchZip, storesView } from './views.ts';

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;

type Tab = 'list' | 'prices' | 'stores' | 'family';
let tab: Tab = 'list';

// Invite links carry the token after #, so it never reaches server logs.
const inviteFrom = (text: string) => text.match(/invite=([A-Za-z0-9_-]+)/)?.[1] ?? text.trim();
let invite = location.hash.startsWith('#invite=') ? location.href : '';
if (invite) history.replaceState(null, '', location.pathname);

function render() {
  const signedIn = !!data.me;
  $('#join').hidden = signedIn;
  $('#app').hidden = !signedIn;
  if (!signedIn) return;

  $('#addForm').hidden = tab !== 'list' || data.base.list.status === 'done';
  $('#zipForm').hidden = tab !== 'stores';
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav button')) {
    b.setAttribute('aria-current', String(b.dataset.tab === tab));
  }
  const views = { list: listView, prices: pricesView, stores: storesView, family: () => familyView(render) };
  $('#view').replaceChildren(...views[tab]());
  status();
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
  addLines(box.value);
  box.value = '';
});

$('#zipForm').addEventListener('submit', (e) => {
  e.preventDefault();
  void searchZip($<HTMLInputElement>('#zip').value.trim());
});

for (const b of document.querySelectorAll<HTMLButtonElement>('nav button')) {
  b.addEventListener('click', () => {
    tab = b.dataset.tab as Tab;
    render();
    scrollTo(0, 0);
  });
}

const linkBox = $<HTMLInputElement>('#inviteLink');
linkBox.value = invite;
$('#joinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = $('#joinError');
  error.textContent = '';
  try {
    await api('/api/join', { token: inviteFrom(linkBox.value), name: $<HTMLInputElement>('#name').value });
    linkBox.value = invite = '';
    await sync();
    render();
  } catch (err) {
    error.textContent = err instanceof Error && err.name === 'Error' ? err.message : 'Joining needs a connection.';
  }
});

// An invite tapped while the app is already open only changes the #.
addEventListener('hashchange', () => {
  if (!location.hash.startsWith('#invite=')) return;
  linkBox.value = location.href;
  history.replaceState(null, '', location.pathname);
});

subscribe(render, status);
onRedraw(render);
render();
void sync();

addEventListener('online', () => void sync());
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void sync());
setInterval(() => document.visibilityState === 'visible' && data.me && void sync(), 5000);

if (import.meta.env.PROD && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js');
