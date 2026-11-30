import { paintWork, shapeLabel } from "./specimen.js";
import { renderFlowerCard } from "./flower-card.js";
import { cloudEnabled, ensureGardenSession, listWorks, voteWork, getWork, removeWork, reportWork } from "./garden-cloud.js";

const element = (id) => document.getElementById(id);
const format = new Intl.NumberFormat("zh-CN");
const pageSize = 24;
const detail = element("detail");
const pages = document.querySelector('meta[name="garden-pages"]');
function apiRoot() {
  if (!pages) return new URL("/api/", location.origin);
  const configured = pages.content.trim();
  if (!configured) return null;
  try {
    const url = new URL(configured);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    url.pathname = url.pathname.replace(/\/?$/, "/") + "api/";
    return url;
  } catch { return null; }
}
const api = cloudEnabled ? null : apiRoot();
const state = {
  page: 1,
  data: null,
  selected: null,
  voterId: api ? saved("voterId") || newVoterId() : null,
  cards: new Map(),
  pendingVotes: new Set(),
  voted: new Set(),
  pageRequest: 0,
  loading: false,
  scope: cloudEnabled && new URLSearchParams(location.search).get("view") === "mine" ? "mine" : "public",
  sort: "new",
  actionBusy: false,
};
if (api) remember("voterId", state.voterId);

function saved(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function remember(key, value) {
  try { localStorage.setItem(key, value); } catch { /* The current tab still holds the vote. */ }
}

function newVoterId() {
  return "v-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

const cardWorks = new WeakMap();
const paintQueue = new Set();
let framePending = false;

function paintVisibleCards() {
  const start = performance.now();
  for (const canvas of paintQueue) {
    paintQueue.delete(canvas);
    if (canvas.isConnected) {
      paintWork(canvas, cardWorks.get(canvas));
      canvas.dataset.painted = "true";
    }
    if (performance.now() - start > 12) break;
  }
  framePending = paintQueue.size > 0;
  if (framePending) requestAnimationFrame(paintVisibleCards);
}

const visibleCards = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    paintQueue.add(entry.target);
    visibleCards.unobserve(entry.target);
  }
  if (!framePending && paintQueue.size) {
    framePending = true;
    requestAnimationFrame(paintVisibleCards);
  }
}, {rootMargin: "200px 0px"});

function statusLabel(status) {
  return ({pending: "等待审核", published: "已在广场绽放", rejected: "未通过审核", hidden: "已下架", deleted: "已撤回"})[status] || "手作泥花";
}
function safeImageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
}
function cloudPhoto(work, detailView = false) {
  const image = document.createElement("img");
  image.className = detailView ? "detail-photo" : "work-photo";
  image.alt = work.name;
  image.width = 640;
  image.height = 689;
  image.loading = detailView ? "eager" : "lazy";
  image.decoding = "async";
  image.referrerPolicy = "no-referrer";
  const source = safeImageUrl(work.previewUrl);
  if (source) image.src = source;
  image.addEventListener("error", () => {
    image.classList.add("image-unavailable");
    image.alt = "图片暂时无法加载，请刷新重试";
  }, {once: true});
  return image;
}
function workLabels(work) {
  if (cloudEnabled) {
    const date = new Date(work.createdAt);
    const time = Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat("zh-CN", {month: "numeric", day: "numeric"}).format(date);
    return [work.name, state.scope === "mine" ? statusLabel(work.status) : time ? time + " · 亲手捏制" : "亲手捏制"];
  }
  const numbered = /^小花(\d+)$/.exec(work.name);
  const family = shapeLabel(work);
  return numbered ? [family, "小花 " + numbered[1]] : [work.name, family];
}

function renderCards() {
  visibleCards.disconnect();
  paintQueue.clear();
  const fragment = document.createDocumentFragment();
  state.cards.clear();
  for (const work of state.data.items) {
    const tile = document.createElement("article");
    tile.className = "flower-item";
    const card = document.createElement("button");
    card.className = "work";
    card.type = "button";
    card.setAttribute("aria-label", "查看" + work.name + (cloudEnabled ? "" : "，" + shapeLabel(work)));
    card.setAttribute("aria-haspopup", "dialog");

    let art;
    if (cloudEnabled) {
      art = cloudPhoto(work);
    } else {
      art = document.createElement("canvas");
      art.width = 448;
      art.height = 438;
      art.setAttribute("aria-hidden", "true");
      cardWorks.set(art, work);
      visibleCards.observe(art);
    }

    const caption = document.createElement("span");
    caption.className = "work-caption";
    const name = document.createElement("strong");
    name.className = "work-name";
    const [title, subtitle] = workLabels(work);
    name.textContent = title;
    const family = document.createElement("small");
    family.className = "work-family";
    family.textContent = subtitle;
    caption.append(name, family);
    card.append(art, caption);
    card.addEventListener("click", () => openDetail(work));

    tile.append(card);
    if (api || cloudEnabled) {
      const vote = document.createElement("button");
      vote.className = "quick-vote";
      vote.type = "button";
      const count = document.createElement("span");
      count.className = "count";
      vote.append(element("heartIcon").content.cloneNode(true), count);
      vote.addEventListener("click", () => voteFor(work));
      const entry = {work, vote, count};
      state.cards.set(work.id, entry);
      updateCardVote(entry);
      tile.append(vote);
    }
    fragment.append(tile);
  }
  element("works").replaceChildren(fragment);
}

function notice(message) {
  element("notice").textContent = message;
  clearTimeout(notice.timer);
  notice.timer = setTimeout(() => { element("notice").textContent = ""; }, 2800);
}

function updatePagination() {
  const data = state.data;
  element("pagination").hidden = !data || data.pages <= 1;
  element("previous").disabled = state.loading || state.page <= 1;
  element("next").disabled = state.loading || !data || state.page >= data.pages;
  element("page").disabled = state.loading;
  if (data) {
    element("page").value = data.page;
    element("page").max = data.pages;
    element("pages").textContent = data.pages;
  }
}

let retryPage = 1;
let retryScroll = false;

function galleryMessage(message, retry, nearPagination = false) {
  const panel = element("galleryState");
  if (message) {
    element(nearPagination ? "pagination" : "works").before(panel);
    element("stateMessage").textContent = message;
    element("retry").hidden = !retry;
    element("emptyStudio").hidden = true;
  }
  panel.hidden = !message;
}

async function loadPage(page, scroll = false) {
  const request = ++state.pageRequest;
  // Track updates received while the server response is in transit.
  const updates = new Map();
  state.pageUpdates = updates;
  state.loading = true;
  element("works").setAttribute("aria-busy", "true");
  const hasWorks = Boolean(state.data?.items.length);
  element("galleryLoading").hidden = hasWorks;
  galleryMessage("");
  element("results").textContent = hasWorks ? "正在加载第 " + page + " 页…" : "正在加载作品…";
  updatePagination();
  try {
    let data;
    if (cloudEnabled) {
      data = await listWorks({page, size: pageSize, scope: state.scope, sort: state.sort});
    } else {
      const url = api ? new URL("works", api) : new URL("./catalog/" + page + ".json", document.baseURI);
      if (api) url.search = new URLSearchParams({ page, size: pageSize });
      const response = await fetch(url, { cache: api ? "no-store" : "default" });
      if (!response.ok) throw new Error("load failed");
      data = await response.json();
    }
    if (request !== state.pageRequest) return;
    for (const work of data.items) {
      work.votes = Math.max(work.votes, updates.get(work.id) ?? 0);
    }
    state.data = data;
    state.page = data.page;
    renderCards();
    element("results").textContent = data.total ? format.format(data.total) + " 件作品" : "广场作品";
    if (!data.items.length) {
      galleryMessage(cloudEnabled ? state.scope === "mine" ? "你还没有发布过花，捏好后就能在这里找到它。" : "花园还空着，来种下第一朵花吧。" : "暂时还没有作品", false);
      element("emptyStudio").hidden = !cloudEnabled;
    }
    if (scroll) element("gallery").scrollIntoView();
  } catch (error) {
    if (request === state.pageRequest) {
      retryPage = page;
      retryScroll = scroll;
      element("results").textContent = hasWorks ? format.format(state.data.total) + " 件作品" : "广场作品";
      const atFooter = hasWorks && scroll;
      galleryMessage(cloudEnabled && error?.message ? error.message : hasWorks ? "第 " + page + " 页加载失败" : "作品暂时加载失败", true, atFooter);
      if (atFooter) element("galleryState").scrollIntoView({block: "nearest"});
    }
  } finally {
    if (request === state.pageRequest) {
      state.loading = false;
      element("galleryLoading").hidden = true;
      state.pageUpdates = null;
      element("works").setAttribute("aria-busy", "false");
      updatePagination();
    }
  }
}

function voteKey(workId, voterId = state.voterId) {
  if (cloudEnabled) return "cloud:" + workId;
  return (pages && api ? api.href + ":" : "") + voterId + ":" + workId;
}

function alreadyVoted(key) {
  if (state.voted.has(key)) return true;
  if (!cloudEnabled && saved("clay-garden-vote:" + key) === "1") {
    state.voted.add(key);
    return true;
  }
  return false;
}

function updateCardVote(entry) {
  const { work, vote, count } = entry;
  count.textContent = format.format(work.votes);
  const key = voteKey(work.id);
  const voted = Boolean(cloudEnabled && work.voted) || alreadyVoted(key);
  const pending = state.pendingVotes.has(key);
  vote.disabled = voted || pending || (cloudEnabled && work.status !== "published");
  vote.setAttribute("aria-pressed", String(voted));
  vote.setAttribute("aria-busy", String(pending));
  const action = pending ? "正在投票" : voted ? "已给" + work.name + "投票" : "给" + work.name + "投一票";
  vote.setAttribute("aria-label", action + "，目前 " + count.textContent + " 票");
}

function updateDetail() {
  const work = state.selected;
  if (!work) return;
  if (!api && !cloudEnabled) {
    element("voteMessage").textContent = "投票暂未开放";
    return;
  }
  element("workVotes").textContent = format.format(work.votes) + " 票";
  const key = voteKey(work.id);
  const voted = Boolean(cloudEnabled && work.voted) || alreadyVoted(key);
  const pending = state.pendingVotes.has(key);
  const unpublished = cloudEnabled && work.status !== "published";
  element("vote").disabled = voted || pending || unpublished;
  element("vote").hidden = unpublished;
  element("ownerActions").hidden = !cloudEnabled || !work.isOwner;
  element("removeWork").hidden = !["published", "pending"].includes(work.status);
  element("reportWork").hidden = !cloudEnabled || work.isOwner || unpublished;
  element("vote").setAttribute("aria-pressed", String(voted));
  element("vote").setAttribute("aria-busy", String(pending));
  element("voteLabel").textContent = voted ? "已投票" : pending ? "正在投票…" : "投一票";
}

function openDetail(work) {
  state.selected = work;
  const [title, subtitle] = workLabels(work);
  element("workName").textContent = title;
  element("workMeta").textContent = subtitle;
  element("voteMessage").textContent = "";
  element("detailArt").hidden = cloudEnabled;
  const previousPhoto = element("detailPhoto");
  if (cloudEnabled) {
    const photo = cloudPhoto(work, true);
    photo.id = "detailPhoto";
    previousPhoto.replaceWith(photo);
  } else {
    previousPhoto.hidden = true;
    paintWork(element("detailArt"), work);
  }
  updateDetail();
  detail.showModal();
}

// A published flower can become a keepsake without replacing the studio draft.
const savedCardDialog = element("savedCardDialog");
let savedCardAsset = null;
let savedCardWork = null;
let savedCardRequest = 0;
let savedCardController = null;

function clearSavedCard() {
  savedCardController?.abort();
  savedCardController = null;
  savedCardRequest++;
  element("savedCardImage").removeAttribute("src");
  element("galleryPrintImage").removeAttribute("src");
  if (savedCardAsset) URL.revokeObjectURL(savedCardAsset.url);
  savedCardAsset = null;
  document.body.classList.remove("printing-saved-card");
}

function imageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(blob);
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("花的图片暂时无法载入，请重试。")); };
    image.src = url;
  });
}

async function prepareSavedCard(work) {
  clearSavedCard();
  const request = savedCardRequest;
  savedCardController = new AbortController();
  const signal = savedCardController.signal;
  element("savedCardImage").hidden = true;
  element("savedCardLoading").hidden = false;
  element("savedCardStatus").textContent = "正在把这朵花装进花卡…";
  element("savedCardRetry").hidden = true;
  element("saveCardFile").disabled = true;
  element("printSavedCard").disabled = true;
  try {
    const result = await getWork(work.id);
    if (request !== savedCardRequest) return;
    if (!result.work?.isOwner) throw new Error("只有自己发布的花可以保存成花卡。");
    const source = safeImageUrl(result.work.previewUrl);
    if (!source) throw new Error("花的图片暂时无法载入，请重试。");
    const response = await fetch(source, { mode: "cors", credentials: "omit", signal });
    if (!response.ok) throw new Error("花的图片暂时无法载入，请重试。");
    const image = await imageFromBlob(await response.blob());
    if (request !== savedCardRequest) return;
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth > 4096 || image.naturalHeight > 4096)
      throw new Error("这张作品图片暂时无法制成花卡。");
    const artwork = document.createElement("canvas");
    artwork.width = image.naturalWidth;
    artwork.height = image.naturalHeight;
    artwork.getContext("2d").drawImage(image, 0, 0);
    if (document.fonts?.ready) await document.fonts.ready;
    if (request !== savedCardRequest) return;
    const model = result.model;
    const palette = [model?.ink, ...(model?.history || []).slice(0, model?.cursor || 0).map(command => command.ink)];
    const title = result.work.name || "我的泥花";
    const card = renderFlowerCard({ artworkCanvas: artwork, title, date: new Date(result.work.createdAt), palette });
    const blob = await new Promise((resolve, reject) => card.toBlob(value => value ? resolve(value) : reject(new Error("花卡生成失败，请重试。")), "image/png"));
    if (request !== savedCardRequest) return;
    const filename = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 60) + "-花卡.png";
    savedCardAsset = { blob, url: URL.createObjectURL(blob), filename, title };
    element("savedCardTitle").textContent = title + "的花卡";
    element("savedCardImage").src = savedCardAsset.url;
    element("savedCardImage").alt = title + "的手作花卡";
    element("savedCardImage").hidden = false;
    element("galleryPrintImage").src = savedCardAsset.url;
    await Promise.all([element("savedCardImage").decode(), element("galleryPrintImage").decode()]);
    if (request !== savedCardRequest) return;
    element("savedCardStatus").textContent = "长按花卡也可以保存图片。";
    element("saveCardFile").disabled = false;
    element("printSavedCard").disabled = false;
  } catch (error) {
    if (request !== savedCardRequest || error?.name === "AbortError") return;
    element("savedCardStatus").textContent = error?.message || "花卡生成失败，请重试。";
    element("savedCardRetry").hidden = false;
  } finally {
    if (request === savedCardRequest) element("savedCardLoading").hidden = true;
  }
}

element("saveWorkCard").addEventListener("click", () => {
  if (!cloudEnabled || !state.selected?.isOwner || state.actionBusy) return;
  savedCardWork = state.selected;
  element("savedCardTitle").textContent = savedCardWork.name + "的花卡";
  savedCardDialog.showModal();
  prepareSavedCard(savedCardWork);
});
element("closeSavedCard").addEventListener("click", () => savedCardDialog.close());
savedCardDialog.addEventListener("close", () => { clearSavedCard(); savedCardWork = null; });
element("savedCardRetry").addEventListener("click", () => { if (savedCardWork) prepareSavedCard(savedCardWork); });
element("saveCardFile").addEventListener("click", async () => {
  const asset = savedCardAsset;
  if (!asset) return;
  const button = element("saveCardFile");
  button.disabled = true;
  try {
    const file = new File([asset.blob], asset.filename, { type: "image/png" });
    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      try {
        // File preparation finishes before this click, retaining user activation
        // for iOS/Android's save/share sheet.
        await navigator.share({ files: [file], title: asset.title + "的花卡" });
        if (savedCardAsset === asset) element("savedCardStatus").textContent = "花卡已交给系统保存或分享。";
        return;
      } catch (error) {
        if (error?.name === "AbortError") {
          if (savedCardAsset === asset) element("savedCardStatus").textContent = "已取消，花卡还在这里，随时可以保存。";
          return;
        }
        // Some browsers advertise file sharing but reject it at runtime.
        // A local PNG download is still available without another network call.
      }
    }
    const link = document.createElement("a");
    link.href = asset.url;
    link.download = asset.filename;
    document.body.append(link);
    link.click();
    link.remove();
    if (savedCardAsset === asset) element("savedCardStatus").textContent = "已开始下载；也可以长按花卡保存图片。";
  } catch {
    if (savedCardAsset === asset) element("savedCardStatus").textContent = "保存没有完成，请重试，或长按花卡保存图片。";
  } finally {
    if (savedCardAsset === asset) button.disabled = false;
  }
});
element("printSavedCard").addEventListener("click", () => {
  if (!savedCardAsset) return;
  document.body.classList.add("printing-saved-card");
  window.print();
});
window.addEventListener("beforeprint", () => {
  if (savedCardAsset && savedCardDialog.open) document.body.classList.add("printing-saved-card");
});
window.addEventListener("afterprint", () => document.body.classList.remove("printing-saved-card"));

function updateVotes(id, votes) {
  if (!Number.isFinite(votes)) return;
  const updates = state.pageUpdates;
  if (updates) updates.set(id, Math.max(updates.get(id) ?? 0, votes));
  const card = state.cards.get(id);
  if (card) {
    card.work.votes = Math.max(card.work.votes, votes);
    updateCardVote(card);
  }
  if (state.selected?.id === id) {
    state.selected.votes = Math.max(state.selected.votes, votes);
    updateDetail();
  }
}

async function voteFor(work) {
  if (!work || (!api && !cloudEnabled) || (cloudEnabled && work.status !== "published")) return;
  const voterId = state.voterId;
  const key = voteKey(work.id, voterId);
  if (state.pendingVotes.has(key) || alreadyVoted(key) || (cloudEnabled && work.voted)) return;
  state.pendingVotes.add(key);
  const entry = state.cards.get(work.id);
  if (entry) updateCardVote(entry);
  element("voteMessage").textContent = "";
  updateDetail();
  let message;
  try {
    let result;
    if (cloudEnabled) {
      await ensureGardenSession();
      result = await voteWork(work.id);
      work.voted = true;
    } else {
      const response = await fetch(new URL("vote", api), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workId: work.id, voterId }),
      });
      if (!response.ok) throw new Error("vote failed");
      result = await response.json();
      if (!result.ok && !result.duplicate) throw new Error("vote rejected");
      remember("clay-garden-vote:" + key, "1");
    }
    state.voted.add(key);
    updateVotes(work.id, result.votes);
    message = result.duplicate ? "已为这件作品投过票" : "已为" + work.name + "投票";
  } catch (error) {
    message = cloudEnabled && error?.message ? error.message : "投票未提交，可以再试一次";
  } finally {
    state.pendingVotes.delete(key);
    if (state.voterId === voterId) {
      const currentEntry = state.cards.get(work.id);
      if (currentEntry) updateCardVote(currentEntry);
      if (detail.open && state.selected?.id === work.id) {
        element("voteMessage").textContent = message;
        updateDetail();
      } else {
        notice(message);
      }
    }
  }
}

function connectVotes() {
  const connection = element("connection");
  const stream = new EventSource(new URL("stream", api));
  stream.onopen = () => {
    connection.textContent = "实时更新";
    connection.dataset.live = "true";
  };
  stream.onerror = () => {
    connection.textContent = "正在重新连接";
    connection.dataset.live = "false";
  };
  stream.addEventListener("vote", (event) => {
    let vote;
    try { vote = JSON.parse(event.data); } catch { return; }
    updateVotes(vote.workId, vote.votes);
    const feed = element("feed");
    const entry = document.createElement("li");
    const work = state.cards.get(vote.workId)?.work;
    const name = document.createElement("strong");
    name.textContent = work?.name ?? "作品 " + vote.workId;
    entry.append(name, " 获得一票");
    if (!feed.dataset.active) {
      feed.replaceChildren();
      feed.dataset.active = "true";
    }
    feed.prepend(entry);
    if (feed.children.length > 8) feed.lastElementChild.remove();
  });
}

const activity = document.querySelector(".activity");
document.addEventListener("pointerdown", event => {
  if (activity.open && !activity.contains(event.target)) activity.open = false;
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && activity.open) {
    activity.open = false;
    activity.querySelector("summary").focus();
  }
});
element("retry").addEventListener("click", () => loadPage(retryPage, retryScroll));
element("reload").addEventListener("click", () => {
  activity.open = false;
  loadPage(state.page);
});
element("previous").addEventListener("click", () => loadPage(state.page - 1, true));
element("next").addEventListener("click", () => loadPage(state.page + 1, true));
element("pagination").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = element("page");
  if (!state.loading && input.checkValidity() && input.valueAsNumber !== state.page) {
    loadPage(input.valueAsNumber, true);
  }
});
element("page").addEventListener("change", () => {
  if (element("page").checkValidity() && element("page").valueAsNumber !== state.page) {
    element("pagination").requestSubmit();
  }
});
detail.addEventListener("click", event => {
  if (event.target !== detail) return;
  const {left, right, top, bottom} = detail.getBoundingClientRect();
  if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) detail.close();
});
element("closeDetail").addEventListener("click", () => detail.close());
element("vote").addEventListener("click", () => voteFor(state.selected));
element("identity").addEventListener("click", () => {
  state.voterId = newVoterId();
  remember("voterId", state.voterId);
  state.voted.clear();
  state.cards.forEach(updateCardVote);
  activity.open = false;
  updateDetail();
  notice("已切换投票身份");
});

function syncCloudControls() {
  for (const button of document.querySelectorAll("[data-scope]")) button.setAttribute("aria-pressed", String(button.dataset.scope === state.scope));
  for (const button of document.querySelectorAll("[data-sort]")) button.setAttribute("aria-pressed", String(button.dataset.sort === state.sort));
  element("scopeNote").hidden = state.scope !== "mine";
  document.querySelector(".garden-sort").hidden = state.scope === "mine";
}
async function switchGallery(kind, value) {
  if (state[kind] === value) return;
  state[kind] = value;
  state.data = null;
  state.cards.clear();
  element("works").replaceChildren();
  syncCloudControls();
  const url = new URL(location.href);
  url.searchParams.delete("work");
  if (state.scope === "mine") url.searchParams.set("view", "mine");
  else url.searchParams.delete("view");
  window.history.replaceState(null, "", url);
  await loadPage(1);
}
for (const button of document.querySelectorAll("[data-scope]")) button.addEventListener("click", () => switchGallery("scope", button.dataset.scope));
for (const button of document.querySelectorAll("[data-sort]")) button.addEventListener("click", () => switchGallery("sort", button.dataset.sort));
element("cloudRefresh").addEventListener("click", () => { if (!state.loading) loadPage(state.page); });
// A revisit refreshes vote counts and temporary image URLs without changing the reader's page.
document.addEventListener("visibilitychange", () => {
  if (cloudEnabled && !document.hidden && !detail.open && !state.loading) loadPage(state.page);
});
element("editWork").addEventListener("click", async () => {
  const work = state.selected;
  if (!cloudEnabled || !work?.isOwner || state.actionBusy) return;
  state.actionBusy = true;
  const button = element("editWork");
  button.disabled = true;
  button.textContent = "正在接回泥花…";
  try {
    const {model, work: savedWork} = await getWork(work.id);
    if (!model || model.version !== 3 || !Array.isArray(model.history)) throw new Error("这朵花的捏制记录暂时无法载入");
    // Older publications may have a title in the row but not in the v3 draft.
    // Carry it into the draft so continuing a published flower preserves its name.
    if (typeof model.flowerName !== "string" || !model.flowerName.trim()) {
      const publishedName = savedWork?.name || work.name;
      if (typeof publishedName === "string" && publishedName.trim()) {
        model.flowerName = publishedName.slice(0, 32);
        let i = model.cursor - 1;
        while (i >= 0 && model.history[i]?.type !== "shape") i--;
        if (i >= 0) model.history[i].flowerName = model.flowerName;
        else model.baseName = model.flowerName;
      }
    }
    const old = sessionStorage.getItem("clay-garden.phone-draft.3");
    if (old) {
      let hasDraft = false;
      try { hasDraft = Boolean(JSON.parse(old).hasClay); } catch { hasDraft = true; }
      if (hasDraft && !window.confirm("工作台已有一朵未完成的花。要用这朵花替换它吗？")) return;
      sessionStorage.setItem("clay-garden.previous-draft.3", old);
    }
    sessionStorage.setItem("clay-garden.phone-draft.3", JSON.stringify(model));
    location.href = "./static/clay3d.html";
  } catch (error) {
    element("voteMessage").textContent = error?.message || "没能接回这朵花，请再试一次";
  } finally {
    state.actionBusy = false;
    button.disabled = false;
    button.textContent = "继续捏这朵花";
  }
});
let removalId = null;
element("removeWork").addEventListener("click", () => {
  if (!state.selected?.isOwner || state.actionBusy) return;
  removalId = state.selected.id;
  element("removeError").textContent = "";
  element("confirmRemove").showModal();
});
element("confirmRemoveButton").addEventListener("click", async () => {
  if (!removalId || state.actionBusy) return;
  state.actionBusy = true;
  const button = element("confirmRemoveButton");
  button.disabled = true;
  button.textContent = "正在撤回…";
  try {
    await removeWork(removalId);
    element("confirmRemove").close();
    detail.close();
    notice("已从广场撤回");
    await loadPage(1);
  } catch (error) {
    element("removeError").textContent = error?.message || "撤回失败，可以重试";
  } finally {
    state.actionBusy = false;
    button.disabled = false;
    button.textContent = "确认撤回";
  }
});
let reportId = null;
element("reportWork").addEventListener("click", () => {
  if (!state.selected || state.selected.isOwner || state.actionBusy) return;
  reportId = state.selected.id;
  element("reportError").textContent = "";
  element("reportDialog").showModal();
});
element("submitReport").addEventListener("click", async () => {
  if (!reportId || state.actionBusy) return;
  state.actionBusy = true;
  const button = element("submitReport");
  button.disabled = true;
  button.textContent = "正在提交…";
  try {
    await ensureGardenSession();
    await reportWork(reportId, element("reportReason").value);
    element("reportDialog").close();
    element("voteMessage").textContent = "举报已收到，谢谢你一起照顾花园。";
  } catch (error) {
    element("reportError").textContent = error?.message || "举报未提交，可以重试";
  } finally {
    state.actionBusy = false;
    button.disabled = false;
    button.textContent = "提交举报";
  }
});

if (cloudEnabled) {
  element("studioLinkLabel").textContent = "发布我的花";
  activity.hidden = true;
  element("identity").hidden = true;
  element("cloudTabs").hidden = false;
  element("cloudFilters").hidden = false;
  document.body.dataset.cloud = "true";
  syncCloudControls();
} else if (api) {
  connectVotes();
} else {
  activity.hidden = true;
  element("vote").hidden = true;
  element("workVotes").hidden = true;
  element("browseOnly").hidden = false;
}
loadPage(1).then(async () => {
  if (!cloudEnabled) return;
  const id = new URLSearchParams(location.search).get("work");
  if (!id) return;
  try {
    const local = state.data?.items.find(work => work.id === id);
    const work = local || (await getWork(id)).work;
    if (work) openDetail(work);
  } catch (error) { notice(error?.message || "这朵花暂时无法查看"); }
});
