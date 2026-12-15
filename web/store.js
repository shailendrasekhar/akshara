// Everything Akshara keeps lives in this browser's IndexedDB: the PDFs
// themselves, what page each is on, and focus sessions. Nothing is uploaded.

const DB_NAME = "akshara";
let dbPromise = null;

function db() {
  dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore("books", { keyPath: "id" });          // metadata
      d.createObjectStore("files");                             // id -> PDF Blob
      d.createObjectStore("sessions", { keyPath: "id", autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function run(storeName, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(storeName, mode);
    const result = fn(tx.objectStore(storeName));
    tx.oncomplete = () => resolve(result instanceof IDBRequest ? result.result : result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const listBooks = async () =>
  (await run("books", "readonly", (s) => s.getAll())).sort((a, b) => b.lastOpened - a.lastOpened);
export const getBook = (id) => run("books", "readonly", (s) => s.get(id));
export const getFile = (id) => run("files", "readonly", (s) => s.get(id));

export async function addBook(meta, blob) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(["books", "files"], "readwrite");
    tx.objectStore("books").put(meta);
    tx.objectStore("files").put(blob, meta.id);
    tx.oncomplete = () => resolve(meta);
    tx.onerror = () => reject(tx.error);
  });
}

export async function updateBook(id, patch) {
  const book = await getBook(id);
  if (!book) return;
  return run("books", "readwrite", (s) => s.put({ ...book, ...patch }));
}

export async function removeBook(id) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(["books", "files"], "readwrite");
    tx.objectStore("books").delete(id);
    tx.objectStore("files").delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export const addSession = (session) => run("sessions", "readwrite", (s) => s.add(session));
export const allSessions = () => run("sessions", "readonly", (s) => s.getAll());

/** Ask the browser not to evict our data (granted silently or with a prompt, browser-dependent). */
export async function persist() {
  try { return await navigator.storage?.persist?.(); } catch { return false; }
}
