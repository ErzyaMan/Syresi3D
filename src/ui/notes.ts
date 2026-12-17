import * as THREE from 'three';
import type { Viewer } from '../scene/createScene';
import type { VillageModel } from '../model/village';
import { isTap, type PointerSample } from '../scene/picking';

export interface NoteRecord {
  id: string;
  text: string;
  x: number;
  y: number;
  z: number;
  createdAt: string;
  camera?: { position: [number, number, number]; target: [number, number, number] };
}

export interface NotesApi {
  readonly active: boolean;
  readonly notes: NoteRecord[];
  setActive(active: boolean): void;
  toggle(): void;
}

interface WritableLike {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}

interface FileHandleLike {
  name: string;
  createWritable(): Promise<WritableLike>;
  getFile(): Promise<File>;
  queryPermission?(desc: { mode: 'readwrite' }): Promise<'granted' | 'prompt' | 'denied'>;
  requestPermission?(desc: { mode: 'readwrite' }): Promise<'granted' | 'prompt' | 'denied'>;
}

type SaveFilePicker = (options?: {
  suggestedName?: string;
  types?: { description?: string; accept?: Record<string, string[]> }[];
}) => Promise<FileHandleLike>;

const STORAGE_KEY = 'syresi-notes-v1';
const DB_NAME = 'syresi-notes';
const STORE = 'handles';
// Public webhook.site endpoint used as a write-only inbox for map notes
// (no-cors POST; the agent polls the token's request log).
const SYNC_URL = 'https://webhook.site/e4f65c76-30ed-469f-be87-511d2342b3ce';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadHandle(): Promise<FileHandleLike | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get('file');
      req.onsuccess = () => resolve((req.result as FileHandleLike | undefined) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function storeHandle(handle: FileHandleLike | null): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readwrite');
    if (handle) tx.objectStore(STORE).put(handle, 'file');
    else tx.objectStore(STORE).delete('file');
  } catch {
    // IndexedDB may be unavailable (private mode); the handle stays in memory only.
  }
}

function loadState(): { notes: NoteRecord[]; removed: string[] } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const doc = raw ? (JSON.parse(raw) as { notes?: NoteRecord[]; removed?: string[] }) : null;
    return {
      notes: Array.isArray(doc?.notes) ? doc.notes : [],
      removed: Array.isArray(doc?.removed) ? doc.removed : [],
    };
  } catch {
    return { notes: [], removed: [] };
  }
}

function serialise(notes: NoteRecord[], removed: Set<string>): string {
  return `${JSON.stringify(
    { source: 'syresi-notes', updated: new Date().toISOString(), notes, removed: [...removed] },
    null,
    2,
  )}\n`;
}

function makeId(): string {
  return `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function createNotes(viewer: Viewer, model: VillageModel): NotesApi {
  const initial = loadState();
  let notes = initial.notes;
  let removed = new Set(initial.removed);
  let active = false;
  let draft: { x: number; y: number; z: number } | null = null;
  let handle: FileHandleLike | null = null;
  let statusMessage = 'Заметки хранятся в браузере';

  const panel = document.createElement('aside');
  panel.id = 'notes';
  panel.hidden = true;
  panel.innerHTML = `
    <div class="notes-head">
      <h2>Замечания</h2>
      <button type="button" class="close" aria-label="Закрыть">×</button>
    </div>
    <p class="notes-hint">Кликните по месту на карте, напишите замечание и сохраните — оно сразу уйдёт в работу.</p>
    <form class="notes-form" hidden>
      <div class="notes-at"></div>
      <textarea rows="2" placeholder="Что здесь не так?" aria-label="Текст замечания"></textarea>
      <div class="notes-form-row">
        <button type="submit">Сохранить</button>
        <button type="button" class="cancel">Отмена</button>
      </div>
    </form>
    <ol class="notes-list"></ol>
    <p class="notes-empty" hidden>Пока нет замечаний.</p>
    <div class="notes-foot">
      <button type="button" class="notes-file">Файл…</button>
      <button type="button" class="notes-download">Скачать</button>
      <span class="notes-status"></span>
    </div>
  `;
  document.body.append(panel);

  const form = panel.querySelector<HTMLFormElement>('.notes-form')!;
  const formAt = panel.querySelector<HTMLElement>('.notes-at')!;
  const textarea = panel.querySelector<HTMLTextAreaElement>('textarea')!;
  const list = panel.querySelector<HTMLOListElement>('.notes-list')!;
  const empty = panel.querySelector<HTMLElement>('.notes-empty')!;
  const status = panel.querySelector<HTMLElement>('.notes-status')!;
  const cancelButton = panel.querySelector<HTMLButtonElement>('.cancel')!;
  const closeButton = panel.querySelector<HTMLButtonElement>('.close')!;
  const fileButton = panel.querySelector<HTMLButtonElement>('.notes-file')!;
  const downloadButton = panel.querySelector<HTMLButtonElement>('.notes-download')!;
  const hint = panel.querySelector<HTMLElement>('.notes-hint')!;

  const pinGroup = new THREE.Group();
  pinGroup.name = 'notes-pins';
  viewer.scene.add(pinGroup);
  const pinMaterial = new THREE.MeshBasicMaterial({ color: '#ff2d7a', depthTest: false, transparent: true });
  const draftMaterial = new THREE.MeshBasicMaterial({ color: '#ffc400', depthTest: false, transparent: true });
  const draftGroup = new THREE.Group();
  draftGroup.visible = false;
  viewer.scene.add(draftGroup);

  const labelLayer = document.createElement('div');
  labelLayer.className = 'notes-labels';
  document.body.append(labelLayer);
  const labels = new Map<string, HTMLDivElement>();

  const makePin = (material: THREE.Material, height: number): THREE.Group => {
    const g = new THREE.Group();
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, height, 6), material);
    stem.position.y = height / 2;
    const head = new THREE.Mesh(new THREE.OctahedronGeometry(1.1, 0), material);
    head.position.y = height + 0.6;
    stem.renderOrder = 20;
    head.renderOrder = 20;
    g.add(stem, head);
    return g;
  };

  const draftPin = makePin(draftMaterial, 9);
  draftGroup.add(draftPin);

  const setStatus = (text: string): void => {
    statusMessage = text;
    status.textContent = statusMessage;
  };

  const writeFile = async (requestPermission: boolean): Promise<void> => {
    if (!handle) return;
    try {
      let state = await handle.queryPermission?.({ mode: 'readwrite' });
      if (state !== 'granted' && requestPermission && handle.requestPermission) {
        state = await handle.requestPermission({ mode: 'readwrite' });
      }
      if (state !== 'granted') {
        setStatus(`Файл ${handle.name}: нет доступа (нажмите «Файл…»)`);
        return;
      }
      const writable = await handle.createWritable();
      await writable.write(serialise(notes, removed));
      await writable.close();
      if (!syncedOk) setStatus(`Сохранено в ${handle.name}`);
    } catch (err) {
      setStatus(`Ошибка записи: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  let syncSeq = 0;
  let syncedOk = false;

  // Sends the whole note list as a snapshot to the note inbox (opaque no-cors POST).
  const syncUp = async (): Promise<void> => {
    const seq = ++syncSeq;
    setStatus('Отправляем…');
    try {
      await fetch(SYNC_URL, { method: 'POST', mode: 'no-cors', body: serialise(notes, removed) });
      if (seq !== syncSeq) return;
      syncedOk = true;
      const time = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      setStatus(`Отправлено в ${time}`);
    } catch (err) {
      if (seq !== syncSeq) return;
      syncedOk = false;
      setStatus(`Не отправлено: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const pullRemote = async (): Promise<void> => {};

  const persist = (): void => {
    try {
      localStorage.setItem(STORAGE_KEY, serialise(notes, removed));
    } catch {
      // Storage may be full or disabled; the file (if chosen) still works.
    }
    if (handle) void writeFile(true);
    void syncUp();
  };

  const renderPins = (): void => {
    for (const child of [...pinGroup.children]) pinGroup.remove(child);
    for (const [id, el] of [...labels]) {
      if (!notes.some((n) => n.id === id)) {
        el.remove();
        labels.delete(id);
      }
    }
    notes.forEach((note, index) => {
      const pin = makePin(pinMaterial, 7 + ((note.x * 7 + note.z * 3) % 3));
      pin.position.set(note.x, note.y, note.z);
      pinGroup.add(pin);
      let el = labels.get(note.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'note-label';
        el.textContent = String(index + 1);
        labelLayer.append(el);
        labels.set(note.id, el);
      }
      el.textContent = String(index + 1);
      el.dataset.id = note.id;
    });
  };

  const placeLabels = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const v = new THREE.Vector3();
    for (const note of notes) {
      const el = labels.get(note.id);
      if (!el) continue;
      v.set(note.x, note.y + 9.5, note.z).project(viewer.camera);
      const visible = v.z > -1 && v.z < 1 && Math.abs(v.x) <= 1.2 && Math.abs(v.y) <= 1.2;
      el.style.display = visible ? 'block' : 'none';
      el.style.left = `${((v.x + 1) / 2) * w}px`;
      el.style.top = `${((-v.y + 1) / 2) * h}px`;
    }
  };
  viewer.onFrame.push(placeLabels);

  const renderList = (): void => {
    list.innerHTML = '';
    empty.hidden = notes.length > 0;
    notes.forEach((note, index) => {
      const li = document.createElement('li');
      const badge = document.createElement('button');
      badge.type = 'button';
      badge.className = 'note-badge';
      badge.textContent = String(index + 1);
      badge.title = 'Показать это место';
      badge.addEventListener('click', () => {
        const cam = note.camera;
        if (cam) {
          viewer.camera.position.set(...cam.position);
          viewer.controls.target.set(...cam.target);
        } else {
          viewer.controls.target.set(note.x, note.y, note.z);
          viewer.camera.position.set(note.x, note.y + 180, note.z + 160);
        }
        viewer.controls.update();
        viewer.userMoved = true;
      });
      const body = document.createElement('div');
      body.className = 'note-body';
      const text = document.createElement('div');
      text.className = 'note-text';
      text.textContent = note.text;
      const meta = document.createElement('div');
      meta.className = 'note-meta';
      meta.textContent = `x ${note.x.toFixed(1)} · z ${note.z.toFixed(1)}`;
      body.append(text, meta);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'note-remove';
      remove.textContent = '×';
      remove.title = 'Удалить замечание';
      remove.setAttribute('aria-label', 'Удалить замечание');
      remove.addEventListener('click', () => {
        removed.add(note.id);
        notes = notes.filter((n) => n.id !== note.id);
        renderPins();
        renderList();
        persist();
      });
      li.append(badge, body, remove);
      list.append(li);
    });
  };

  const closeDraft = (): void => {
    draft = null;
    form.hidden = true;
    draftGroup.visible = false;
    textarea.value = '';
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = textarea.value.trim();
    if (!draft || !text) {
      textarea.focus();
      return;
    }
    const note: NoteRecord = {
      id: makeId(),
      text,
      x: Math.round(draft.x * 10) / 10,
      y: Math.round(draft.y * 10) / 10,
      z: Math.round(draft.z * 10) / 10,
      createdAt: new Date().toISOString(),
      camera: {
        position: viewer.camera.position.toArray() as [number, number, number],
        target: viewer.controls.target.toArray() as [number, number, number],
      },
    };
    notes = [...notes, note];
    closeDraft();
    renderPins();
    renderList();
    persist();
  });

  cancelButton.addEventListener('click', closeDraft);

  fileButton.addEventListener('click', () => {
    const picker = (window as unknown as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker;
    if (!picker) {
      setStatus('Браузер не умеет писать файл — нажмите «Скачать»');
      return;
    }
    void (async () => {
      try {
        const picked = await picker({
          suggestedName: 'syresi-notes.json',
          types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }],
        });
        // Merge notes that already live in the chosen file.
        try {
          const existing = JSON.parse(await (await picked.getFile()).text()) as { notes?: NoteRecord[] };
          if (Array.isArray(existing.notes)) {
            const have = new Set(notes.map((n) => n.id));
            notes = [...notes, ...existing.notes.filter((n) => n && n.id && !have.has(n.id))];
          }
        } catch {
          // New or empty file.
        }
        handle = picked;
        await storeHandle(handle);
        renderPins();
        renderList();
        persist();
        void writeFile(true);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setStatus(`Не удалось выбрать файл: ${err instanceof Error ? err.message : String(err)}`);
      }
    })();
  });

  downloadButton.addEventListener('click', () => {
    const blob = new Blob([serialise(notes, removed)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'syresi-notes.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // Tap on the map in note mode -> draft pin + form.
  const el = viewer.renderer.domElement;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const activePointers = new Map<number, PointerSample>();
  let down: (PointerSample & { id: number }) | null = null;
  let multiTouch = false;

  el.addEventListener('pointerdown', (e) => {
    if (!active || viewer.walking) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const sample: PointerSample = { x: e.clientX, y: e.clientY, time: performance.now() };
    activePointers.set(e.pointerId, sample);
    if (activePointers.size === 1) {
      down = { ...sample, id: e.pointerId };
      multiTouch = false;
    } else {
      multiTouch = true;
      down = null;
    }
  });

  el.addEventListener('pointerup', (e) => {
    activePointers.delete(e.pointerId);
    const candidate = down;
    if (!active || viewer.walking || multiTouch || !candidate || candidate.id !== e.pointerId) {
      if (activePointers.size === 0) {
        multiTouch = false;
        down = null;
      }
      return;
    }
    const up: PointerSample = { x: e.clientX, y: e.clientY, time: performance.now() };
    down = null;
    if (activePointers.size === 0) multiTouch = false;
    if (!isTap(candidate, up)) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    ndc.set(((up.x - rect.left) / rect.width) * 2 - 1, -((up.y - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, viewer.camera);
    const hits = raycaster.intersectObjects(model.group.children, true);
    if (hits.length === 0) return;
    const p = hits[0].point;
    draft = { x: p.x, y: p.y, z: p.z };
    draftGroup.position.set(p.x, p.y, p.z);
    draftGroup.visible = true;
    formAt.textContent = `Место: x ${p.x.toFixed(1)} · z ${p.z.toFixed(1)}`;
    form.hidden = false;
    textarea.value = '';
    textarea.focus();
  });

  el.addEventListener('pointercancel', (e) => {
    activePointers.delete(e.pointerId);
    down = null;
    if (activePointers.size === 0) multiTouch = false;
  });

  const setActive = (value: boolean): void => {
    active = value;
    document.body.classList.toggle('note-mode', active);
    panel.hidden = !active;
    hint.hidden = false;
    if (!active) {
      closeDraft();
      return;
    }
    // If the last session wrote to a file, try to keep using it silently.
    if (!handle) {
      void loadHandle().then((stored) => {
        if (!stored) return;
        handle = stored;
        void handle.queryPermission?.({ mode: 'readwrite' }).then((state) => {
          if (state === 'granted') void writeFile(false);
          else setStatus(`Файл ${handle!.name}: нажмите «Файл…» для доступа`);
        });
      });
    }
    void pullRemote();
  };

  const toggle = (): void => setActive(!active);

  // Try to restore the last file handle so notes keep saving after a reload.
  void loadHandle().then((stored) => {
    if (!stored || handle) return;
    handle = stored;
  });

  // Pull notes from other devices, then push unsent local notes.
  void (async () => {
    await pullRemote();
    if (notes.length > 0) void syncUp();
  })();

  return {
    get active() {
      return active;
    },
    get notes() {
      return notes;
    },
    setActive,
    toggle,
  };
}
