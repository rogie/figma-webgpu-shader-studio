const localKeys = new Set([
  "figma-shader-studio:drafts",
  "figma-shader-studio:active-draft",
  "shader-studio.chatPlans.v1",
  "shader-studio.chatThreads.v1",
]);
const buildKey = "shader-studio.chatPlanBuild.v1:";
const databases = {
  draftMedia: { name: "figma-shader-studio:draft-media", store: "media" },
  chatThreads: { name: "shader-studio.chatThreads.v2", store: "threads" },
};
const format = "shader-studio-browser-backup-v1";

function allowedLocalKey(key) {
  return localKeys.has(key) || key.startsWith(buildKey);
}

function openDatabase(table, create) {
  const { name, store } = databases[table];
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      if (!create) {
        request.transaction.abort();
        resolve(null);
        return;
      }
      const records = request.result.createObjectStore(store, { keyPath: "key" });
      if (table === "draftMedia") records.createIndex("draftId", "draftId");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Close other Shader Studio tabs and try again."));
  });
}

async function accessRecords(table, newRecords) {
  const db = await openDatabase(table, Boolean(newRecords?.length));
  if (!db) return [];
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(databases[table].store, newRecords ? "readwrite" : "readonly");
      const store = transaction.objectStore(databases[table].store);
      const read = newRecords ? null : store.getAll();
      for (const record of newRecords || []) store.add(record);
      transaction.oncomplete = () => resolve(read?.result || []);
      transaction.onabort = () => reject(transaction.error || new Error("The backup could not be stored."));
    });
  } finally {
    db.close();
  }
}

function encodeBlob(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function readBackup() {
  const storage = {};
  for (const key of Object.keys(localStorage)) {
    if (allowedLocalKey(key)) storage[key] = localStorage.getItem(key);
  }
  const media = await accessRecords("draftMedia");
  const draftMedia = await Promise.all(media.map(async ({ blob, ...record }) => ({
    ...record, bytes: await encodeBlob(blob),
  })));
  return { format, storage, draftMedia, chatThreads: await accessRecords("chatThreads") };
}

function decodeDraftMedia({ bytes, draftId, roleId, key, name, type, size, lastModified, updatedAt }) {
  if (typeof draftId !== "string" || !draftId.startsWith("draft:") || typeof roleId !== "string" || !roleId ||
      key !== `local-draft-media:v1:${encodeURIComponent(draftId)}/${encodeURIComponent(roleId)}` ||
      typeof name !== "string" || typeof type !== "string" || typeof bytes !== "string") {
    throw new Error("Invalid draft media in backup.");
  }
  const binary = atob(bytes);
  if (binary.length !== size) throw new Error("Draft media is incomplete.");
  const blob = new Blob([Uint8Array.from(binary, (character) => character.charCodeAt(0))], { type });
  return { key, draftId, roleId, blob, name, type, size, lastModified, updatedAt };
}

async function newRecords(table, incoming) {
  const stored = new Map((await accessRecords(table)).map((record) => [record.key, record]));
  const added = [];
  for (const record of incoming) {
    if (stored.has(record.key)) {
      const { blob, ...current } = stored.get(record.key);
      const { blob: copy, ...metadata } = record;
      if (JSON.stringify(current) !== JSON.stringify(metadata) ||
          (blob && (!copy || await encodeBlob(blob) !== await encodeBlob(copy)))) {
        throw new Error("This browser already has a different copy of an item in the backup.");
      }
    } else {
      stored.set(record.key, record);
      added.push(record);
    }
  }
  return added;
}

async function restoreBackup(backup) {
  if (backup?.format !== format || !backup.storage || Array.isArray(backup.storage) ||
      typeof backup.storage !== "object" || !Array.isArray(backup.draftMedia) || !Array.isArray(backup.chatThreads)) {
    throw new Error("Choose a Shader Studio browser backup.");
  }
  const storage = Object.entries(backup.storage);
  for (const [key, value] of storage) {
    if (!allowedLocalKey(key) || typeof value !== "string") throw new Error("Invalid browser backup entry.");
    const current = localStorage.getItem(key);
    if (current !== null && current !== value) {
      throw new Error("This browser already has different Shader Studio data. Restore in a fresh browser profile.");
    }
  }
  for (const record of backup.chatThreads) {
    if (record?.key === "migration") continue;
    if (typeof record?.id !== "string" || record.key !== `thread:${record.id}` || !Array.isArray(record.messages)) {
      throw new Error("Invalid chat history in backup.");
    }
  }

  const draftMedia = await newRecords("draftMedia", backup.draftMedia.map(decodeDraftMedia));
  const chatThreads = await newRecords("chatThreads", backup.chatThreads);
  await accessRecords("draftMedia", draftMedia);
  await accessRecords("chatThreads", chatThreads);
  const changed = [];
  try {
    for (const [key, value] of storage) {
      if (localStorage.getItem(key) === value) continue;
      if (localStorage.getItem(key) !== null) throw new Error("Close other Shader Studio tabs and try again.");
      localStorage.setItem(key, value);
      changed.push(key);
    }
  } catch (error) {
    for (const key of changed) localStorage.removeItem(key);
    throw error;
  }
}

const status = document.querySelector("#status");
const form = document.querySelector("#restore");
const download = document.querySelector("#download");
const restore = form.querySelector("button");

async function run(action) {
  download.disabled = restore.disabled = true;
  status.textContent = "";
  try {
    status.textContent = await action();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    download.disabled = restore.disabled = false;
  }
}

download.onclick = () => run(async () => {
  const data = new Blob([JSON.stringify(await readBackup())], { type: "application/json" });
  const url = URL.createObjectURL(data);
  const link = document.createElement("a");
  link.href = url;
  link.download = "shader-studio-browser-backup.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return "Backup downloaded.";
});

form.onsubmit = (event) => {
  event.preventDefault();
  run(async () => {
    const file = document.querySelector("#backup").files[0];
    await restoreBackup(JSON.parse(await file.text()));
    return "Backup restored. Open Shader Studio to see your drafts and chat history.";
  });
};
