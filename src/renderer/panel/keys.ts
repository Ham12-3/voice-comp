// API keys section. The panel can save or clear a key and see whether one is
// set; it never gets a key's value back.

import { SECRET_LABELS, type SecretId, type SecretStatus } from '../../shared/secrets';

const api = window.buddy;

function statusBadge(s: SecretStatus): { cls: string; text: string } {
  if (s.stored) return { cls: 'granted', text: 'Saved' };
  if (s.fromEnv) return { cls: 'granted', text: 'From environment' };
  return { cls: 'missing', text: 'Not set' };
}

function renderRow(s: SecretStatus, rerender: (list: SecretStatus[]) => void): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'key-row';

  const name = document.createElement('div');
  name.className = 'name';
  name.textContent = SECRET_LABELS[s.id].label;
  const badge = statusBadge(s);
  const b = document.createElement('span');
  b.className = `badge ${badge.cls}`;
  b.textContent = badge.text;
  name.append(b);

  const hint = document.createElement('div');
  hint.className = 'why';
  hint.textContent = SECRET_LABELS[s.id].hint;

  const form = document.createElement('form');
  const input = document.createElement('input');
  input.type = 'password';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = s.stored ? 'Paste a new key to replace it' : 'Paste key';
  const save = document.createElement('button');
  save.type = 'submit';
  save.textContent = 'Save';
  form.append(input, save);

  if (s.stored) {
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'secondary';
    clear.textContent = 'Remove';
    clear.addEventListener('click', () => void submit(s.id, ''));
    form.append(clear);
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (input.value.trim()) void submit(s.id, input.value);
  });

  async function submit(id: SecretId, value: string): Promise<void> {
    save.disabled = true;
    try {
      rerender(await api.secrets.set(id, value));
    } finally {
      input.value = '';
      save.disabled = false;
    }
  }

  li.append(name, hint, form);
  return li;
}

export async function mountKeys(list: HTMLUListElement): Promise<void> {
  const rerender = (statuses: SecretStatus[]) => {
    list.replaceChildren(...statuses.map((s) => renderRow(s, rerender)));
  };
  rerender(await api.secrets.status());
}
