"use strict";

const TIME_ZONE = "Asia/Singapore";
const byId = (id) => document.getElementById(id);
const searchText = new WeakMap();
const requestTimeout = 8000;
const entriesByYear = new Map();
const loadPromises = new Map();
const loadErrors = new Map();
let years = [];
let catalogError = null;
let dataGeneration = 0;
let authoringSession = false;
let lastArchive = null;

const state = { year: "", query: "" };
const authoring = {
  connected: false,
  status: null,
  newButton: null,
  editorDialog: null,
  editorForm: null,
  editorImages: [],
  originalEntry: null,
  creation: null,
  busy: false,
  confirmDialog: null,
  confirmResolver: null,
};
const lightbox = {
  dialog: null,
  image: null,
  caption: null,
  trigger: null,
  returnScroll: null,
};

function importDataModule(path) {
  const url = new URL(path, location.href);
  url.searchParams.set("v", String(Date.now()));
  return import(url.href);
}

async function fetchJson(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), requestTimeout);
  try {
    const response = await fetch(path, { ...options, signal: controller.signal });
    const result = response.type === "opaqueredirect" ? null : await response.json();
    return { response, result };
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("Cloud request timed out.");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeYears(value) {
  if (!Array.isArray(value) || value.some((year) => (
    (typeof year !== "string" && !Number.isInteger(year)) || !/^\d{4}$/.test(String(year))
  ))) {
    throw new TypeError("Invalid Journal catalog.");
  }
  return [...new Set(value.map(String))].sort((left, right) => right.localeCompare(left));
}

function validateEntries(value, year) {
  if (!Array.isArray(value)) throw new TypeError(`Journal ${year} must export an array.`);
  const ids = new Set();
  for (const entry of value) {
    if (!entry || typeof entry.id !== "string" || ids.has(entry.id)) {
      throw new TypeError(`Journal ${year} contains an invalid or duplicate id.`);
    }
    if (typeof entry.publishedAt !== "string" || entry.publishedAt.slice(0, 4) !== year
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(entry.publishedAt)
      || Number.isNaN(Date.parse(entry.publishedAt)) || typeof entry.content !== "string"
      || !Array.isArray(entry.images) || entry.images.some((image) => (
        !image || typeof image.src !== "string" || typeof image.alt !== "string"
      ))) {
      throw new TypeError(`Journal ${entry.id} contains invalid data.`);
    }
    if (entry.updatedAt && Number.isNaN(Date.parse(entry.updatedAt))) {
      throw new TypeError(`Journal ${entry.id} has an invalid update timestamp.`);
    }
    ids.add(entry.id);
  }
  return [...value].sort((left, right) => right.publishedAt.localeCompare(left.publishedAt));
}

export async function loadPublicCatalog(fallback = importDataModule) {
  try {
    const { response, result } = await fetchJson("/data/journal/catalog", { cache: "no-store" });
    if (!response.ok) throw new Error("Journal catalog could not be loaded.");
    return normalizeYears(result.years);
  } catch {
    return normalizeYears((await fallback("journals/catalog.js")).default.years);
  }
}

export async function loadPublicYear(year, fallback = importDataModule) {
  try {
    const { response, result } = await fetchJson(`/data/journal/year/${year}`, { cache: "no-store" });
    // A removed year must not reappear from an older Pages deployment.
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Journal ${year} could not be loaded.`);
    return validateEntries(result.entries, year);
  } catch {
    return validateEntries((await fallback(`journals/${year}.js`)).default, year);
  }
}

function routeHash(year) {
  return `#journal${year ? `/${year}` : ""}`;
}

export function requestedYear(availableYears, hash) {
  const match = /^#journal\/(\d{4})$/.exec(hash);
  return match && availableYears.includes(match[1]) ? match[1] : availableYears[0] || "";
}

function updateRoute(year, replace = false) {
  const url = new URL(location.href);
  url.hash = routeHash(year);
  history[replace ? "replaceState" : "pushState"](null, "", url);
}

function loadYear(year) {
  if (!year) return Promise.resolve([]);
  if (entriesByYear.has(year)) return Promise.resolve(entriesByYear.get(year));
  if (loadPromises.has(year)) return loadPromises.get(year);
  loadErrors.delete(year);
  const generation = dataGeneration;
  const promise = loadPublicYear(year)
    .then((entries) => {
      if (generation !== dataGeneration) return;
      if (entries === null) {
        years = years.filter((candidate) => candidate !== year);
        if (state.year === year) {
          state.year = years[0] || "";
          updateRoute(state.year, true);
        }
        render();
        return;
      }
      entriesByYear.set(year, entries);
      return entries;
    })
    .catch((error) => {
      if (generation !== dataGeneration) return;
      loadErrors.set(year, error);
      throw error;
    })
    .finally(() => {
      if (loadPromises.get(year) === promise) loadPromises.delete(year);
    });
  loadPromises.set(year, promise);
  return promise;
}

const timeFormatter = new Intl.DateTimeFormat("en", {
  day: "2-digit", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: TIME_ZONE,
});
const monthFormatter = new Intl.DateTimeFormat("en", { month: "long", year: "numeric", timeZone: "UTC" });

function formatTimestamp(value) {
  const parts = timeFormatter.formatToParts(new Date(value));
  const part = (type) => parts.find((candidate) => candidate.type === type)?.value || "";
  return `${part("day")} ${part("month")} ${part("year")} · ${part("hour")}:${part("minute")}`;
}

function formatMonth(month) {
  return monthFormatter.format(new Date(`${month}-01T00:00:00Z`));
}

function canAuthor() {
  return authoring.connected && !catalogError;
}

function renderYearFilter() {
  const container = byId("year-filter");
  container.replaceChildren();
  container.hidden = years.length === 0;
  for (const year of years) {
    const button = document.createElement("button");
    button.className = "year-filter-button";
    button.type = "button";
    button.dataset.year = year;
    button.setAttribute("aria-pressed", String(year === state.year));
    button.textContent = year;
    container.append(button);
  }
}

function renderEntry(entry) {
  const fragment = byId("journal-template").content.cloneNode(true);
  const post = fragment.querySelector(".journal-post");
  const header = fragment.querySelector(".journal-post-header");
  const time = fragment.querySelector(".journal-time");
  const content = fragment.querySelector(".journal-content");
  const media = fragment.querySelector(".journal-media");
  post.id = `journal-${entry.id}`;

  const published = document.createElement("time");
  published.dateTime = entry.publishedAt;
  published.textContent = formatTimestamp(entry.publishedAt);
  time.append(published);
  if (entry.updatedAt) {
    const updated = document.createElement("time");
    updated.dateTime = entry.updatedAt;
    updated.textContent = formatTimestamp(entry.updatedAt);
    time.append(" · Edited ", updated);
  }

  if (canAuthor()) {
    const actions = document.createElement("div");
    actions.className = "journal-actions";
    for (const [action, label, className] of [
      ["edit", "Edit", "journal-action-button"],
      ["delete", "Delete", "journal-action-button danger-action"],
    ]) {
      const button = document.createElement("button");
      button.className = className;
      button.type = "button";
      button.dataset.journalAction = action;
      button.dataset.journalId = entry.id;
      button.textContent = label;
      actions.append(button);
    }
    header.append(actions);
  }

  if (entry.content) {
    const paragraph = document.createElement("p");
    paragraph.textContent = entry.content;
    content.append(paragraph);
  }
  content.hidden = content.childElementCount === 0;

  media.dataset.count = String(entry.images.length);
  for (const imageData of entry.images) {
    const button = document.createElement("button");
    const image = document.createElement("img");
    const alt = imageData.alt || "";
    button.className = "journal-image-button";
    button.type = "button";
    button.dataset.journalImage = "";
    button.dataset.imageSrc = imageData.src;
    button.dataset.imageAlt = alt;
    button.setAttribute("aria-label", alt ? `View larger: ${alt}` : "View image larger");
    image.className = "journal-image";
    image.src = imageData.src;
    image.alt = alt;
    image.loading = "lazy";
    image.decoding = "async";
    button.append(image);
    media.append(button);
  }
  media.hidden = entry.images.length === 0;
  return fragment;
}

function renderMessage(message) {
  const notice = document.createElement("p");
  notice.className = "empty-state";
  notice.textContent = message;
  byId("archive-list").append(notice);
}

function renderArchive() {
  const container = byId("archive-list");
  if (catalogError || (state.year && !entriesByYear.has(state.year))) {
    lastArchive = null;
    container.replaceChildren();
    byId("archive-summary").textContent = "";
    if (catalogError) return renderMessage("Journal data could not be loaded.");
    renderMessage(loadErrors.has(state.year)
      ? `Journal ${state.year} could not be loaded.`
      : `Loading Journal ${state.year}...`);
    return;
  }

  const query = state.query.trim().toLocaleLowerCase();
  const all = entriesByYear.get(state.year) || [];
  const entries = !query ? all : all.filter((entry) => {
    if (!searchText.has(entry)) {
      const text = [entry.content, ...entry.images.map((image) => image.alt)].filter(Boolean).join(" ");
      searchText.set(entry, text.toLocaleLowerCase());
    }
    return searchText.get(entry).includes(query);
  });
  // Preserve the existing nodes and focus when filtering yields the same posts.
  const editable = canAuthor();
  if (entries.length && lastArchive?.year === state.year && lastArchive.editable === editable
    && lastArchive.entries.length === entries.length
    && entries.every((entry, index) => entry === lastArchive.entries[index])) return;
  lastArchive = { year: state.year, editable, entries };
  container.replaceChildren();
  byId("archive-summary").textContent = `${entries.length} ${entries.length === 1 ? "post" : "posts"}${state.year ? ` in ${state.year}` : ""}`;
  if (!entries.length) {
    renderMessage(query ? "No journal entries match this search." : "No journal entries have been published yet.");
    return;
  }

  const groups = new Map();
  for (const entry of entries) {
    const month = entry.publishedAt.slice(0, 7);
    if (!groups.has(month)) groups.set(month, []);
    groups.get(month).push(entry);
  }
  for (const [month, monthEntries] of groups) {
    const section = document.createElement("section");
    const heading = document.createElement("h2");
    const feed = document.createElement("div");
    section.className = "journal-month-group";
    heading.className = "journal-month-title";
    heading.id = `month-${month}`;
    heading.textContent = formatMonth(month);
    feed.className = "journal-feed";
    section.setAttribute("aria-labelledby", heading.id);
    for (const entry of monthEntries) feed.append(renderEntry(entry));
    section.append(heading, feed);
    container.append(section);
  }
}

function render() {
  renderYearFilter();
  if (state.year && !entriesByYear.has(state.year)
    && !loadPromises.has(state.year) && !loadErrors.has(state.year) && !catalogError) {
    const requested = state.year;
    loadYear(requested)
      .then(() => {
        if (state.year === requested) renderArchive();
      })
      .catch(() => {
        if (state.year === requested) renderArchive();
      });
  }
  renderArchive();
}

function selectYear(year) {
  if (!years.includes(year)) return;
  if (year === state.year && !loadErrors.has(year)) return;
  loadErrors.delete(year);
  if (year !== state.year) updateRoute(year);
  state.year = year;
  render();
}

function applyRoute() {
  if (location.hash === "#archive" || catalogError) return;
  const year = requestedYear(years, location.hash);
  loadErrors.delete(year);
  state.year = year;
  if (location.hash !== routeHash(year)) updateRoute(year, true);
  render();
}

function openLightbox(trigger) {
  if (lightbox.dialog.open) return;
  const alt = trigger.dataset.imageAlt || "";
  lightbox.trigger = trigger;
  lightbox.returnScroll = { left: window.scrollX, top: window.scrollY };
  lightbox.image.src = trigger.dataset.imageSrc || "";
  lightbox.image.alt = alt;
  lightbox.caption.textContent = alt;
  lightbox.caption.hidden = !alt;
  lightbox.dialog.showModal();
  lightbox.dialog.querySelector('[data-lightbox-action="close"]').focus({ preventScroll: true });
  window.scrollTo(lightbox.returnScroll.left, lightbox.returnScroll.top);
}

function setAuthoringBusy(busy) {
  authoring.busy = busy;
  if (authoring.newButton) authoring.newButton.disabled = busy || !canAuthor();
  if (authoring.editorForm) {
    for (const control of authoring.editorForm.elements) control.disabled = busy;
  }
}

function setAuthoringStatus(message, kind = "status") {
  if (!authoring.status) return;
  authoring.status.textContent = message;
  authoring.status.dataset.kind = kind;
}

function setEditorMessage(message, kind = "status") {
  const element = authoring.editorDialog?.querySelector(".editor-message");
  if (!element) return;
  element.textContent = message;
  element.dataset.kind = kind;
}

async function editorRequest(action, payload) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90_000);
  try {
    const response = await fetch(`/api/journal/${action}`, {
      signal: controller.signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "The cloud authoring request failed.");
    return result;
  } catch (error) {
    if (error instanceof TypeError || error instanceof SyntaxError || error.name === "AbortError") {
      throw new Error("Could not confirm the change. Check the published entries before retrying.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function operationFeedback(result, message) {
  const sync = result?.sync;
  if (!sync?.enabled) return message;
  if (sync.state === "synced") return `${message} ${sync.message || ""}`.trim();
  if (sync.state === "unchanged") return `${message} No remote update was needed.`;
  return `${message} ${sync.message || ""}`.trim();
}

function resetEditor() {
  for (const image of authoring.editorImages) {
    if (image.kind === "new") URL.revokeObjectURL(image.previewUrl);
  }
  authoring.editorImages = [];
  authoring.originalEntry = null;
  authoring.creation = null;
  authoring.editorForm.reset();
  authoring.editorDialog.querySelector(".editor-image-list").replaceChildren();
  setEditorMessage("");
}

function openNewEditor() {
  if (!canAuthor() || authoring.busy) return;
  resetEditor();
  authoring.editorDialog.querySelector(".dialog-title").textContent = "New Journal";
  authoring.editorDialog.querySelector('[data-editor-action="save"]').textContent = "Publish";
  authoring.editorDialog.querySelector(".editor-published-at").hidden = true;
  authoring.editorDialog.showModal();
  authoring.editorForm.elements.content.focus();
}

function openEditEditor(id) {
  const entry = entriesByYear.get(state.year)?.find((candidate) => candidate.id === id);
  if (!entry) return;
  resetEditor();
  authoring.originalEntry = structuredClone(entry);
  authoring.editorForm.elements.content.value = entry.content;
  authoring.editorImages = entry.images.map((image) => ({
    key: crypto.randomUUID(),
    kind: "existing",
    src: image.src,
    alt: image.alt || "",
    previewUrl: new URL(image.src, location.href).href,
  }));
  renderEditorImages();
  authoring.editorDialog.querySelector(".dialog-title").textContent = "Edit Journal";
  authoring.editorDialog.querySelector('[data-editor-action="save"]').textContent = "Save";
  const published = authoring.editorDialog.querySelector(".editor-published-at");
  published.hidden = false;
  published.textContent = `Published ${formatTimestamp(entry.publishedAt)}`;
  authoring.editorDialog.showModal();
  authoring.editorForm.elements.content.focus();
}

export function hasUnsavedChanges(original, content, images) {
  const initial = original?.images || [];
  return content !== (original?.content || "").replaceAll("\r\n", "\n")
    || images.length !== initial.length
    || images.some((image, index) => image.kind === "new"
      || image.src !== initial[index].src || image.alt !== initial[index].alt);
}

function requestEditorClose() {
  if (authoring.busy) return;
  const changed = hasUnsavedChanges(
    authoring.originalEntry, authoring.editorForm.elements.content.value, authoring.editorImages,
  );
  if (!changed || window.confirm("Discard unsaved changes?")) closeEditor();
}

function closeEditor() {
  if (authoring.editorDialog.open) authoring.editorDialog.close();
  resetEditor();
}

function addEditorImages(event) {
  const accepted = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);
  const rejected = [];
  for (const file of event.currentTarget.files) {
    if (!accepted.has(file.type)) {
      rejected.push(file.name);
      continue;
    }
    authoring.editorImages.push({
      key: crypto.randomUUID(),
      kind: "new",
      file,
      alt: "",
      previewUrl: URL.createObjectURL(file),
    });
  }
  event.currentTarget.value = "";
  renderEditorImages();
  setEditorMessage(
    rejected.length ? `Unsupported image: ${rejected.join(", ")}` : "",
    rejected.length ? "error" : "status",
  );
}

function removeEditorImage(key) {
  const image = authoring.editorImages.find((candidate) => candidate.key === key);
  if (image?.kind === "new") URL.revokeObjectURL(image.previewUrl);
  authoring.editorImages = authoring.editorImages.filter((candidate) => candidate.key !== key);
  renderEditorImages();
}

function renderEditorImages() {
  const list = authoring.editorDialog.querySelector(".editor-image-list");
  list.replaceChildren();
  for (const imageData of authoring.editorImages) {
    const item = document.createElement("div");
    const image = document.createElement("img");
    const alt = document.createElement("input");
    const remove = document.createElement("button");
    item.className = "editor-image-item";
    item.dataset.imageKey = imageData.key;
    image.className = "editor-image-preview";
    image.src = imageData.previewUrl;
    image.alt = "";
    alt.className = "field-input";
    alt.type = "text";
    alt.value = imageData.alt;
    alt.placeholder = "Alternative text (optional)";
    alt.setAttribute("aria-label", "Image alternative text");
    remove.className = "editor-image-remove";
    remove.type = "button";
    remove.dataset.removeImage = imageData.key;
    remove.textContent = "Remove";
    item.append(image, alt, remove);
    list.append(item);
  }
}

function confirmDeletion() {
  if (authoring.confirmResolver) return Promise.resolve(false);
  authoring.confirmDialog.returnValue = "cancel";
  authoring.confirmDialog.showModal();
  return new Promise((resolve) => { authoring.confirmResolver = resolve; });
}

function singaporeTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZone: TIME_ZONE,
  }).formatToParts(date);
  const part = (type) => parts.find((candidate) => candidate.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}:${part("second")}+08:00`;
}

function createJournalId(timestamp) {
  const compact = timestamp.slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  const random = [...crypto.getRandomValues(new Uint8Array(2))]
    .map((value) => value.toString(16).padStart(2, "0")).join("");
  return `${compact}-${random}`;
}

function encodeImageFile(image) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const result = String(reader.result || "");
      const separator = result.indexOf(",");
      if (separator < 0) {
        reject(new Error(`Image ${image.file.name} could not be encoded.`));
        return;
      }
      resolve({
        key: image.key,
        name: image.file.name,
        type: image.file.type,
        data: result.slice(separator + 1),
      });
    });
    reader.addEventListener("error", () => reject(
      reader.error || new Error(`Image ${image.file.name} could not be read.`),
    ));
    reader.readAsDataURL(image.file);
  });
}

export function selectedAfterWrite(availableYears, current, target, selectTarget) {
  if (selectTarget && availableYears.includes(target)) return target;
  return availableYears.includes(current) ? current : availableYears[0] || "";
}

function applyJournalData(year, result, selectTarget = false) {
  if (String(result.year) !== year) throw new Error("Unexpected Journal year.");
  const entries = validateEntries(result.entries, year);
  const nextYears = normalizeYears(result.years);
  if (nextYears.includes(year) !== Boolean(entries.length)) throw new Error("Inconsistent Journal catalog.");
  dataGeneration += 1;
  loadPromises.clear();
  years = nextYears;
  for (const cached of entriesByYear.keys()) {
    if (!years.includes(cached)) entriesByYear.delete(cached);
  }
  catalogError = null;
  loadErrors.delete(year);
  if (entries.length) entriesByYear.set(year, entries);
  state.year = selectedAfterWrite(years, state.year, year, selectTarget);
  if (location.hash !== routeHash(state.year)) updateRoute(state.year, !selectTarget);
  render();
}

export function creationIdentity(editor) {
  if (!editor.creation) {
    const publishedAt = singaporeTimestamp();
    editor.creation = { publishedAt, id: createJournalId(publishedAt) };
  }
  return editor.creation;
}

async function saveEditor(event) {
  event.preventDefault();
  if (!canAuthor() || authoring.busy) return;
  const body = authoring.editorForm.elements.content.value.trim();
  if (!body && authoring.editorImages.length === 0) {
    setEditorMessage("Add content or at least one image.", "error");
    return;
  }
  setAuthoringBusy(true);
  setEditorMessage(authoring.originalEntry ? "Saving..." : "Publishing...");
  let completed = false;
  try {
    const original = authoring.originalEntry;
    const selected = state.year;
    const { publishedAt, id } = original || creationIdentity(authoring);
    const imageSpecs = authoring.editorImages.map((image) => image.kind === "existing"
      ? { kind: "existing", src: image.src, alt: image.alt.trim() }
      : { kind: "new", key: image.key, alt: image.alt.trim() });
    const uploads = await Promise.all(
      authoring.editorImages.filter((image) => image.kind === "new").map(encodeImageFile),
    );
    const result = await editorRequest("save", {
      mode: original ? "edit" : "create",
      ...(original ? { baseEntry: original } : {}),
      entry: { id, publishedAt, content: body, images: [] },
      images: imageSpecs,
      uploads,
    });
    applyJournalData(publishedAt.slice(0, 4), result, !original && state.year === selected);
    setAuthoringStatus(operationFeedback(
      result,
      result.status === "unchanged"
        ? "No Journal changes to save."
        : (result.status === "updated" ? "Journal updated." : "Journal published."),
    ));
    completed = true;
  } catch (error) {
    setEditorMessage(error.message || "The Journal could not be saved.", "error");
  } finally {
    setAuthoringBusy(false);
    if (completed) closeEditor();
  }
}

async function deleteJournal(id) {
  const year = state.year;
  const currentEntries = entriesByYear.get(year) || [];
  const entry = currentEntries.find((candidate) => candidate.id === id);
  if (!entry || !(await confirmDeletion())) return;
  setAuthoringBusy(true);
  setAuthoringStatus("Deleting Journal...");
  try {
    const result = await editorRequest("delete", { year, id, baseEntry: entry });
    applyJournalData(year, result);
    setAuthoringStatus(operationFeedback(result, "Journal deleted."));
  } catch (error) {
    setAuthoringStatus(error.message || "The Journal could not be deleted.", "error");
  } finally {
    setAuthoringBusy(false);
  }
}

async function setupCloudAuthoring() {
  const authLink = byId("auth-link");
  const setLoginReturn = () => {
    const current = `${location.pathname}${location.search}${location.hash}`;
    authLink.href = `/api/session?return=${encodeURIComponent(current)}`;
  };
  setLoginReturn();
  authLink.addEventListener("click", () => { if (!authoringSession) setLoginReturn(); });
  try {
    const { response, result } = await fetchJson("/api/session", {
      cache: "no-store",
      credentials: "same-origin",
      redirect: "manual",
    });
    if (!response.ok || response.type === "opaqueredirect" || !result.authenticated || !result.canEdit) return;
  } catch {
    return;
  }

  authoringSession = true;
  authLink.textContent = "Log out";
  authLink.href = "/cdn-cgi/access/logout";

  const row = byId("journal-authoring-template").content.cloneNode(true);
  authoring.status = row.querySelector(".journal-authoring-status");
  authoring.newButton = row.querySelector('[data-authoring-action="new"]');
  byId("journal-editor-slot").append(row);

  const editor = byId("journal-editor-template").content.cloneNode(true);
  authoring.editorDialog = editor.querySelector("dialog");
  authoring.editorForm = editor.querySelector("form");
  document.body.append(editor);

  const confirm = byId("confirm-template").content.cloneNode(true);
  authoring.confirmDialog = confirm.querySelector("dialog");
  document.body.append(confirm);

  authoring.newButton.addEventListener("click", openNewEditor);
  authoring.editorForm.addEventListener("submit", saveEditor);
  authoring.editorForm.elements.images.addEventListener("change", addEditorImages);
  authoring.editorDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    requestEditorClose();
  });
  for (const button of authoring.editorDialog.querySelectorAll('[data-editor-action="close"]')) {
    button.addEventListener("click", requestEditorClose);
  }

  const imageList = authoring.editorDialog.querySelector(".editor-image-list");
  imageList.addEventListener("input", (event) => {
    const item = event.target.closest("[data-image-key]");
    const image = authoring.editorImages.find((candidate) => candidate.key === item?.dataset.imageKey);
    if (image && event.target.matches("input")) image.alt = event.target.value;
  });
  imageList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-image]");
    if (button) removeEditorImage(button.dataset.removeImage);
  });

  for (const button of authoring.confirmDialog.querySelectorAll("[data-confirm-value]")) {
    button.addEventListener("click", () => authoring.confirmDialog.close(button.dataset.confirmValue));
  }
  authoring.confirmDialog.addEventListener("close", () => {
    authoring.confirmResolver?.(authoring.confirmDialog.returnValue === "delete");
    authoring.confirmResolver = null;
  });

  try {
    const { response, result } = await fetchJson("/api/authoring/status", { cache: "no-store" });
    if (!response.ok) throw new Error(result.error || "Cloud authoring is unavailable.");
    authoring.connected = !result.journalError;
    authoring.newButton.disabled = !canAuthor();
    setAuthoringStatus(
      result.journalError
        ? result.journalError
        : `Cloud Journal authoring is enabled${result.publishing?.branch ? ` on ${result.publishing.branch}` : ""}.`,
      result.journalError ? "error" : "status",
    );
  } catch {
    authoring.connected = false;
    authoring.newButton.disabled = true;
    setAuthoringStatus("Cloud authoring is unavailable. Reload or sign in again.", "error");
  }
  render();
}

function setupLightbox() {
  const fragment = byId("journal-lightbox-template").content.cloneNode(true);
  lightbox.dialog = fragment.querySelector("dialog");
  lightbox.image = fragment.querySelector(".journal-lightbox-image");
  lightbox.caption = fragment.querySelector(".journal-lightbox-caption");
  document.body.append(fragment);
  const close = () => lightbox.dialog.close();
  lightbox.dialog.addEventListener("click", (event) => { if (event.target === lightbox.dialog) close(); });
  lightbox.dialog.querySelector('[data-lightbox-action="close"]').addEventListener("click", close);
  lightbox.image.addEventListener("click", close);
  lightbox.dialog.addEventListener("close", () => {
    const trigger = lightbox.trigger;
    const scroll = lightbox.returnScroll;
    lightbox.trigger = null;
    lightbox.returnScroll = null;
    lightbox.image.removeAttribute("src");
    requestAnimationFrame(() => {
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
      if (scroll) window.scrollTo(scroll.left, scroll.top);
    });
  });
}

async function initialize() {
  renderMessage("Loading Journal...");
  try {
    years = await loadPublicCatalog();
    state.year = requestedYear(years, location.hash);
    if (location.hash !== routeHash(state.year)) updateRoute(state.year, true);
  } catch (error) {
    catalogError = error;
  }
  state.query = byId("search-input").value;
  byId("footer-text").textContent = `© ${new Date().getFullYear()} Xayah Hina. All rights reserved.`;
  setupLightbox();

  document.querySelector(".skip-link").addEventListener("click", (event) => {
    event.preventDefault();
    byId("search-input").focus();
  });
  byId("year-filter").addEventListener("click", (event) => {
    const button = event.target.closest("[data-year]");
    if (button) selectYear(button.dataset.year);
  });
  byId("search-input").addEventListener("input", (event) => {
    state.query = event.currentTarget.value;
    renderArchive();
  });
  byId("archive-list").addEventListener("click", (event) => {
    const image = event.target.closest("[data-journal-image]");
    if (image) {
      openLightbox(image);
      return;
    }
    const button = event.target.closest("[data-journal-action]");
    if (!button || !canAuthor() || authoring.busy) return;
    if (button.dataset.journalAction === "edit") openEditEditor(button.dataset.journalId);
    if (button.dataset.journalAction === "delete") void deleteJournal(button.dataset.journalId);
  });

  let routeQueued = false;
  const scheduleRoute = () => {
    if (routeQueued) return;
    routeQueued = true;
    queueMicrotask(() => {
      routeQueued = false;
      applyRoute();
    });
  };
  window.addEventListener("popstate", scheduleRoute);
  window.addEventListener("hashchange", scheduleRoute);

  render();
  void setupCloudAuthoring();
}

if (typeof document !== "undefined") initialize().catch((error) => {
  console.error("Journal initialization failed.", error);
  const message = document.createElement("p");
  message.className = "empty-state";
  message.textContent = "The page could not be initialized.";
  byId("archive-list")?.replaceChildren(message);
});
