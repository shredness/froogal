// Everything is built with textContent, never innerHTML: family members' input is untrusted.
type Child = Node | string | false | null | undefined;
type Props = Record<string, unknown>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'value') (el as HTMLInputElement).value = String(v);
    else if (k === 'checked') (el as HTMLInputElement).checked = true;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...children.filter((c): c is Node | string => !!c || c === ''));
  // A select's value can only be set once its options exist.
  if (tag === 'select' && props.value !== undefined) (el as HTMLSelectElement).value = String(props.value);
  return el;
}

export const button = (label: string, onclick: () => void, cls = '') =>
  h('button', { type: 'button', class: cls, onclick }, label);

export const field = (label: string, input: HTMLElement) => h('label', { class: 'field' }, h('span', {}, label), input);

export const check = (label: string, input: HTMLInputElement) => h('label', { class: 'check' }, input, label);

const dialog = () => document.querySelector('dialog')!;

export function openDialog(title: string, ...body: Child[]) {
  const d = dialog();
  d.replaceChildren(
    h('div', { class: 'dhead' }, h('h2', {}, title), button('Close', () => d.close())),
    ...body.filter((c): c is Node | string => !!c),
  );
  if (!d.open) d.showModal();
}

export const closeDialog = () => dialog().close();

export const money = (n: number) => '$' + n.toFixed(2);

export function perUnit(unitPrice: number | undefined, unit: string | undefined) {
  if (unitPrice === undefined) return 'size not set';
  const price = unitPrice < 1 && unit !== 'ct' ? (unitPrice * 100).toFixed(1) + '¢' : money(unitPrice);
  return `${price}/${unit}`;
}

export function today() {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export const uid = () => crypto.randomUUID();
