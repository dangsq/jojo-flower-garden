import { paintWork, shapeLabel } from "./specimen.js";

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
const api = apiRoot();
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

function workLabels(work) {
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
    card.setAttribute("aria-label", "查看" + work.name + "，" + shapeLabel(work));
    card.setAttribute("aria-haspopup", "dialog");

    const art = document.createElement("canvas");
    art.width = 448;
    art.height = 438;
    art.setAttribute("aria-hidden", "true");
    cardWorks.set(art, work);
    visibleCards.observe(art);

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
    if (api) {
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
    const url = api ? new URL("works", api) : new URL("./catalog/" + page + ".json", document.baseURI);
    if (api) url.search = new URLSearchParams({ page, size: pageSize });
    const response = await fetch(url, { cache: api ? "no-store" : "default" });
    if (!response.ok) throw new Error("load failed");
    const data = await response.json();
    if (request !== state.pageRequest) return;
    for (const work of data.items) {
      work.votes = Math.max(work.votes, updates.get(work.id) ?? 0);
    }
    state.data = data;
    state.page = data.page;
    renderCards();
    element("results").textContent = data.total ? format.format(data.total) + " 件作品" : "广场作品";
    if (!data.items.length) galleryMessage("暂时还没有作品", false);
    if (scroll) element("gallery").scrollIntoView();
  } catch {
    if (request === state.pageRequest) {
      retryPage = page;
      retryScroll = scroll;
      element("results").textContent = hasWorks ? format.format(state.data.total) + " 件作品" : "广场作品";
      const atFooter = hasWorks && scroll;
      galleryMessage(hasWorks ? "第 " + page + " 页加载失败" : "作品暂时加载失败", true, atFooter);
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
  return (pages && api ? api.href + ":" : "") + voterId + ":" + workId;
}

function alreadyVoted(key) {
  if (state.voted.has(key)) return true;
  if (saved("clay-garden-vote:" + key) === "1") {
    state.voted.add(key);
    return true;
  }
  return false;
}

function updateCardVote(entry) {
  const { work, vote, count } = entry;
  count.textContent = format.format(work.votes);
  const key = voteKey(work.id);
  const voted = alreadyVoted(key);
  const pending = state.pendingVotes.has(key);
  vote.disabled = voted || pending;
  vote.setAttribute("aria-pressed", String(voted));
  vote.setAttribute("aria-busy", String(pending));
  const action = pending ? "正在投票" : voted ? "已给" + work.name + "投票" : "给" + work.name + "投一票";
  vote.setAttribute("aria-label", action + "，目前 " + count.textContent + " 票");
}

function updateDetail() {
  const work = state.selected;
  if (!work) return;
  if (!api) {
    element("voteMessage").textContent = "投票暂未开放";
    return;
  }
  element("workVotes").textContent = format.format(work.votes) + " 票";
  const key = voteKey(work.id);
  const voted = alreadyVoted(key);
  const pending = state.pendingVotes.has(key);
  element("vote").disabled = voted || pending;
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
  paintWork(element("detailArt"), work);
  updateDetail();
  detail.showModal();
}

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
  if (!work || !api) return;
  const voterId = state.voterId;
  const key = voteKey(work.id, voterId);
  if (state.pendingVotes.has(key) || alreadyVoted(key)) return;
  state.pendingVotes.add(key);
  const entry = state.cards.get(work.id);
  if (entry) updateCardVote(entry);
  element("voteMessage").textContent = "";
  updateDetail();
  let message;
  try {
    const response = await fetch(new URL("vote", api), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workId: work.id, voterId }),
    });
    if (!response.ok) throw new Error("vote failed");
    const result = await response.json();
    if (!result.ok && !result.duplicate) throw new Error("vote rejected");
    state.voted.add(key);
    remember("clay-garden-vote:" + key, "1");
    updateVotes(work.id, result.votes);
    message = result.duplicate ? "已为这件作品投过票" : "已为" + work.name + "投票";
  } catch {
    message = "投票未提交，可以再试一次";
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

if (api) {
  connectVotes();
} else {
  activity.hidden = true;
  element("vote").hidden = true;
  element("workVotes").hidden = true;
  element("browseOnly").hidden = false;
}
loadPage(1);
