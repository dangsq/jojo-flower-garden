import { cloudConfig } from './garden-config.js';

export const cloudEnabled = Boolean(cloudConfig?.env && cloudConfig?.accessKey);
const bucketName = 'garden-previews';
let appPromise;
let sessionPromise;
const signed = new Map();
const errors = {
  GARDEN_AUTH_REQUIRED: '游客身份暂时无法连接，请检查网络后重试。',
  GARDEN_RATE_LIMIT: '操作有点频繁，休息一会儿再来吧。',
  GARDEN_NOT_FOUND: '这朵花已被撤回或下架，请刷新广场。',
  GARDEN_FORBIDDEN: '只能修改自己发布的花。',
  GARDEN_ADMIN_REQUIRED: '这个操作需要花园管理员处理。',
  GARDEN_INVALID_INPUT: '作品信息不完整，请重新预览后发布。',
  GARDEN_INVALID_MODEL: '作品数据暂时无法保存，请继续编辑后重新发布。',
  GARDEN_EMPTY_MODEL: '先捏一朵花，再把它放进广场吧。',
  GARDEN_MODEL_TOO_COMPLEX: '这件作品有些复杂，请先保存花卡，再试着精简一些。',
  GARDEN_INVALID_QUERY: '页面加载失败，请重新打开广场。',
};

function failure(error, fallback = '连接花园失败，请检查网络后重试。') {
  if (error?.gardenMessage) return error;
  const detail = String(error?.message || error?.error_description || error?.msg || error || '');
  const code = Object.keys(errors).find(key => detail.includes(key));
  const result = new Error(code ? errors[code] : fallback);
  result.code = code || error?.code || 'GARDEN_NETWORK_ERROR';
  result.gardenMessage = true;
  return result;
}

function inputError(message) {
  const error = new Error(message);
  error.gardenMessage = true;
  return error;
}

async function getApp() {
  if (!cloudEnabled) throw inputError('当前为本机预览，请在在线花园发布作品。');
  if (!appPromise) {
    appPromise = import('./vendor/cloudbase.esm.js').then(({ default: cloudbase }) => {
      const app = cloudbase.init({ ...cloudConfig, auth: { detectSessionInUrl: true } });
      app.auth.onAuthStateChange((event) => {
        if (event === 'SIGNED_OUT') signed.clear();
        window.dispatchEvent(new CustomEvent('garden-session-change', { detail: { event } }));
      });
      return app;
    }).catch(error => { appPromise = null; throw failure(error); });
  }
  return appPromise;
}

export async function ensureGardenSession() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const app = await getApp();
      let result = await app.auth.getSession();
      if (result.error) throw result.error;
      if (!result.data?.session) {
        // Guest mode is explicitly selected for this garden. The SDK creates a
        // signed server identity; no local voter-id is trusted by the database.
        const login = await app.auth.signInAnonymously();
        if (login.error) throw login.error;
        result = await app.auth.getSession();
        if (result.error) throw result.error;
      }
      const uid = result.data?.session?.user?.id;
      if (typeof uid !== 'string' || !uid || uid === 'anon') throw new Error('GARDEN_AUTH_REQUIRED');
      return { uid };
    })().catch(error => { throw failure(error); }).finally(() => { sessionPromise = null; });
  }
  return sessionPromise;
}

async function rpc(name, params) {
  await ensureGardenSession();
  const app = await getApp();
  try {
    const result = await app.rdb().rpc(name, params);
    if (result.error) throw result.error;
    if (result.data == null) throw new Error('Empty database response');
    return result.data;
  } catch (error) {
    throw failure(error);
  }
}

function checkedImageUrl(value) {
  if (!value) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid image URL');
  return url.href;
}

async function addPreviews(works) {
  const app = await getApp();
  const now = Date.now();
  const missing = [...new Set(works.map(work => work.previewPath))].filter(path => path && (!signed.has(path) || signed.get(path).until < now));
  if (missing.length) {
    const { data, error } = await app.storage.from(bucketName).createSignedUrls(missing, 120);
    if (error) throw failure(error, '花的图片暂时加载失败，请重试。');
    for (const item of data || []) {
      if (!item.error && item.fullSignedURL) {
        signed.set(item.path, { url: checkedImageUrl(item.fullSignedURL), until: now + 45000 });
      }
    }
  }
  return works.map(work => ({ ...work, previewUrl: signed.get(work.previewPath)?.url || null }));
}

export async function listWorks({ page = 1, size = 24, scope = 'public', sort = 'new' } = {}) {
  const result = await rpc('garden_list_works', { p_page: page, p_size: size, p_scope: scope, p_sort: sort });
  return { ...result, items: await addPreviews(result.items) };
}

export async function getWork(id) {
  const result = await rpc('garden_get_work', { p_id: id });
  return { ...result, work: (await addPreviews([result.work]))[0] };
}

export async function publishWork({ name, previewDataUrl, model, clientRequestId }) {
  const { uid } = await ensureGardenSession();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientRequestId || '')) throw inputError('请重新预览这朵花后再发布。');
  const title = String(name || '').trim();
  if (!title || title.length > 32) throw inputError('给花起一个 1–32 字的名字吧。');
  if (!model?.hasClay || model.version !== 3) throw inputError('先捏一朵花，再发布吧。');
  if (new TextEncoder().encode(JSON.stringify(model)).length > 2097152) throw inputError('作品有些复杂，请先保存花卡，再精简一些。');
  if (typeof previewDataUrl !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(previewDataUrl) || previewDataUrl.length > 1400000) throw inputError('预览图片太大或无效，请重新生成花卡。');
  const blob = await (await fetch(previewDataUrl)).blob();
  if (blob.size > 1048576 || blob.size < 16) throw inputError('预览图片太大，请重新生成花卡。');
  const requestId = clientRequestId.toLowerCase();
  const previewPath = `${uid}/${requestId}.png`;
  const app = await getApp();
  const bucket = app.storage.from(bucketName);
  try {
    const exists = await bucket.exists(previewPath);
    if (exists.error) throw exists.error;
    if (!exists.data) {
      const upload = await bucket.upload(previewPath, blob, { contentType: 'image/png', cacheControl: '300', upsert: false });
      if (upload.error) {
        // The first upload may have completed despite a timeout. Keep the same
        // request key and confirm the object before allowing the DB publication.
        const after = await bucket.exists(previewPath);
        if (after.error || !after.data) throw upload.error;
      }
    }
    const result = await rpc('garden_publish_work', { p_name: title, p_preview_path: previewPath, p_model: model, p_request_id: requestId });
    if (result.work?.status === 'deleted' || result.work?.status === 'hidden') {
      throw inputError('这版作品已被撤回或下架，继续捏或改名后再发布吧。');
    }
    // Publication itself is already durable. Preview-signing is performed when
    // the gallery loads, so a transient image request cannot misreport failure.
    return result;
  } catch (error) {
    throw failure(error, '发布没有完成，作品还在这里，稍后可以重试。');
  }
}

export function voteWork(id) { return rpc('garden_vote', { p_id: id }); }
export async function removeWork(id) {
  const result = await rpc('garden_remove_work', { p_id: id });
  signed.clear();
  return result;
}
export function reportWork(id, reason) { return rpc('garden_report_work', { p_id: id, p_reason: reason }); }
