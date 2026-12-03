'use strict';
const fs = require('node:fs/promises');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const { readBootIdentity, sameBoot } = require('./boot-identity.cjs');
const {createHash, randomUUID} = require('node:crypto');

const {audioContentIdentity} = require('./audio-content-identity.cjs');
const filename = 'performance.json';
const proxyName = /^jj-[0-9a-f]{64}\.mp4$/;
function readPerformance(directory) {
  let data;
  try { data = JSON.parse(readFileSync(path.join(directory, filename), 'utf8')); } catch {}
  return {
    defaultProxy: data?.defaultProxy !== false,
    hdrMode: data?.hdrMode === 'preserve' ? 'preserve' : 'sdr',
    optimization: ['smooth','quality'].includes(data?.optimization) ? data.optimization : 'smart',
    location: typeof data?.location === 'string' && path.isAbsolute(data.location)
      ? data.location : path.join(directory, '佳剪代理'),
  };
}
async function atomicWrite(file, bytes) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.mkdir(path.dirname(file), {recursive:true});
    await fs.writeFile(temp, bytes, {flag:'wx',mode:0o600});
    await fs.rename(temp,file);
  } finally { await fs.rm(temp,{force:true}).catch(()=>{}); }
}
async function fingerprint(file, variant) {
  const info = await fs.stat(file);
  if (!info.isFile()) throw new Error('素材路径不是文件。');
  const normalized = process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);
  return createHash('sha256').update(JSON.stringify([normalized,info.size,info.mtimeMs,info.ctimeMs,variant])).digest('hex');
}

function createPerformanceCache(directory, {inspect,thumbnail,encode,supportsHdrToneMap,onSettingsChanged,measureMusicLoudness,bootTime=readBootIdentity}) {
  let state = readPerformance(directory), writes = Promise.resolve();
  const meta = path.join(directory,'material-cache-v1'), pending = new Map();
  const budget = require('./cache-budget.cjs').createCacheBudget(meta);
  budget.track(state.location).catch(()=>{});
  let proxyScope = new AbortController(), warmScope = new AbortController(), closing = false;
  let metadataEpoch=0;
  const lifetime = new AbortController();
  const musicReads = require('./waveform-cache.cjs').createWaveformCache();
  let activeEncode, queuedPreview, queuedTimeline, queuedWarm, sequence = 0, timelineEpoch=0;
  function serializeChange(fn) {
    const update = writes.then(fn);
    writes = update.catch(() => {});
    return update;
  }
  async function settledSettings() {
    await writes;
    return {...state};
  }
  function once(key, fn) {
    if (!pending.has(key)) pending.set(key, Promise.resolve().then(fn).finally(()=>pending.delete(key)));
    return pending.get(key);
  }
  async function proxyEntries(dir) {
    const entries=await fs.readdir(dir,{withFileTypes:true}).catch(error=>{
      if (error.code==='ENOENT') return [];
      throw error;
    });
    return entries.filter(e=>e.isFile() && proxyName.test(e.name)).map(e=>path.join(dir,e.name));
  }
  async function view() {
    const snapshot = state;
    let bytes=0;
    for(const file of await proxyEntries(snapshot.location)) bytes+=(await fs.stat(file).catch(()=>null))?.size ?? 0;
    return {...snapshot,bytes,cacheBytes:await budget.bytes(snapshot.location)};
  }
  function change(patch) {
    return serializeChange(async()=>{
      if (!patch || Object.keys(patch).some(key => !Object.hasOwn(state, key))) throw new Error('性能设置无效。');
      const next={...state,...patch};
      if (typeof next.defaultProxy !== 'boolean' || !['sdr','preserve'].includes(next.hdrMode) ||
          !['smooth','quality','smart'].includes(next.optimization) || !path.isAbsolute(next.location)) throw new Error('性能设置无效。');
      if (next.location !== state.location) await fs.mkdir(next.location,{recursive:true});
      await atomicWrite(path.join(directory,filename),JSON.stringify(next));
      if (next.location !== state.location || next.optimization !== state.optimization || next.hdrMode !== state.hdrMode) await resetProxies();
      const previous=state;
      state=next;
      onSettingsChanged?.(previous, next);
      return view();
    });
  }
  function resetProxies() {
    proxyScope.abort();
    proxyScope=new AbortController();
    queuedPreview?.resolve(null);
    queuedTimeline?.resolve(null);
    queuedWarm?.resolve(null);
    queuedPreview = queuedTimeline = queuedWarm = undefined;
    return activeEncode?.promise.catch(() => {});
  }
  function startEncode(task) {
    activeEncode = task;
    task.encode(task.controller?.signal).then(task.resolve, task.reject).finally(() => {
      activeEncode = undefined;
      const next = queuedPreview ?? queuedTimeline ?? queuedWarm;
      if (next === queuedPreview) queuedPreview = undefined;
      else if (next === queuedTimeline) queuedTimeline = undefined;
      else queuedWarm = undefined;
      if (next) startEncode(next);
    });
  }
  function queueEncode(file, encode, background, order) {
    const existing = [activeEncode, queuedPreview, queuedTimeline, queuedWarm].find(task => task?.file === file && !task.controller?.signal.aborted);
    if (existing) {
      if(!background) {
        existing.foreground=true;
        if(existing===queuedTimeline || existing===queuedWarm) {
          if(existing===queuedWarm) queuedWarm=undefined;
          else queuedTimeline=undefined;
          queuedPreview?.resolve(null);
          queuedPreview=existing;
        }
      }
      return existing.promise;
    }
    const controller=background==='timeline' ? new AbortController() : undefined;
    const task = { file, encode, order, controller, ...Promise.withResolvers() };
    if (!activeEncode) startEncode(task);
    else if (background==='timeline') {
      queuedTimeline?.resolve(null);
      queuedTimeline = task;
    } else if (background) {
      queuedWarm?.resolve(null);
      queuedWarm = task;
    } else if (queuedPreview && queuedPreview.order > order) task.resolve(null);
    else {
      queuedPreview?.resolve(null);
      queuedPreview = task;
    }
    return task.promise;
  }
  function cancelTimeline() {
    timelineEpoch++;
    if(queuedTimeline && !queuedTimeline.foreground) {
      queuedTimeline.resolve(null);queuedTimeline=undefined;
    }
    if(!activeEncode?.foreground) activeEncode?.controller?.abort();
  }
  async function inspectCached(file,kind,{signal}={}) {
    signal?.throwIfAborted();
    const epoch=metadataEpoch;
    const variant=['inspect-v2',kind];
    const key=await fingerprint(file,variant), dest=path.join(meta,key+'.json');
    const asset=await once(dest,async()=>{
      try {
        const cached=JSON.parse(await fs.readFile(dest,'utf8'));
        if(cached.path===file && cached.kind===kind && (kind==='image'||cached.duration>0)) return cached;
      } catch {}
      // Preloading and opening a draft can share this probe. Cancelling one caller
      // must not cancel the other caller's metadata read.
      const probed=await inspect(file,kind,{signal:lifetime.signal});
      if (await fingerprint(file,variant) === key && epoch===metadataEpoch) await atomicWrite(dest,JSON.stringify(probed)).then(()=>budget.track(state.location,dest)).catch(()=>{});
      return probed;
    });
    signal?.throwIfAborted();
    return asset;
  }
  // The playback and export callers share one bounded queue and one identity-based disk cache.
  async function musicLoudness(asset, authorize, scope = lifetime.signal) {
    const file = asset.path;
    const variant = ['music-loudness-v1',asset.audioIndex];
    async function identity(signal) {
      await authorize();
      const digest = await audioContentIdentity(file,{signal,authorize});
      const normalized = process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);
      return createHash('sha256').update(JSON.stringify([normalized,digest,variant])).digest('hex');
    }
    const key = await identity(scope);
    const dest = path.join(meta,key+'.json');
    const epoch = metadataEpoch;
    const measurement = await musicReads.get(key,signal => once(dest,async()=>{
      signal.throwIfAborted();
      await authorize();
      const cached = await fs.readFile(dest,'utf8').then(JSON.parse).catch(()=>null);
      const hit = cached && [cached.integratedLufs,cached.truePeakDbtp].every(v=>v === null || Number.isFinite(v));
      const result = hit ? {integratedLufs:cached.integratedLufs,truePeakDbtp:cached.truePeakDbtp}
        : await measureMusicLoudness(asset,{signal});
      signal.throwIfAborted();
      if (key !== await identity(signal) || epoch !== metadataEpoch) return null;
      if (!hit) await atomicWrite(dest,JSON.stringify(result)).then(()=>budget.track(state.location,dest)).catch(()=>{});
      return result;
    }));
    scope.throwIfAborted();
    await authorize();
    if (epoch !== metadataEpoch) return null;
    if (!measurement && await identity(scope) !== key) return null;
    return {key,measurement};
  }
  async function poster(asset,options={}) {
    if(asset.kind!=='video') return null;
    const epoch=metadataEpoch;
    const variant=['poster-v2',options.time ?? null,asset.hdr ? await supportsHdrToneMap() : false];
    const key=await fingerprint(asset.path,variant);
    const dest=path.join(meta,key+'.jpg');
    options.signal?.throwIfAborted();
    const posterBytes = await once(dest,async()=>{
      try { return await fs.readFile(dest); } catch {}
      const bytes=await thumbnail(asset,{...options,signal:lifetime.signal});
      if(bytes && await fingerprint(asset.path,variant) === key && epoch===metadataEpoch) await atomicWrite(dest,bytes).then(()=>budget.track(state.location,dest)).catch(()=>{});
      return bytes;
    });
    options.signal?.throwIfAborted();
    return posterBytes;
  }
  async function proxy(asset, {readyOnly=false,background=false,retime,fps=retime?.fps ?? 30,original=retime?.original ?? false}={}) {
    const order = ++sequence, epoch=timelineEpoch;
    await writes;
    const sourceEdge=Math.max(asset.width,asset.height);
    const edge=original ? sourceEdge : {smart:640,smooth:480,quality:1280}[state.optimization];
    if(closing || (background===true && warmScope.signal.aborted) || asset.kind!=='video' || asset.alpha) return null;
    if (![24,25,30,60].includes(fps) || typeof original !== 'boolean') return null;
    if (retime) {
      if (typeof retime.original !== 'boolean' || !Number.isFinite(retime.rate) || retime.rate < 4 || retime.rate > 30
        || ![24,25,30,60].includes(retime.fps) || !(asset.duration / retime.rate >= 1/retime.fps)) return null;
    } else if (!asset.hdr && !asset.vfr && sourceEdge<=edge) return null;
    const dir=state.location, proxySignal=proxyScope.signal;
    const outputEdge=Math.min(sourceEdge,edge);
    const hdrMode=asset.hdr && (state.hdrMode==='preserve' || !await supportsHdrToneMap()) ? 'preserve' : 'sdr';
    const variant=['proxy-v2',outputEdge,fps,hdrMode,retime?.rate,original];
    const key=await fingerprint(asset.path,variant), file=path.join(dir,'jj-'+key+'.mp4');
    const cached = (await fs.stat(file).catch(()=>null))?.size;
    if (closing || proxySignal.aborted || (background==='timeline' && epoch!==timelineEpoch)) return null;
    if (cached || readyOnly) return cached ? file : null;
    return queueEncode(file,async(taskSignal)=>{
      const signal=taskSignal ? AbortSignal.any([proxySignal,taskSignal]) : proxySignal;
      signal.throwIfAborted();
      if((await fs.stat(file).catch(()=>null))?.size) return file;
      await fs.mkdir(dir,{recursive:true});
      const temp=path.join(dir,'.jj-'+randomUUID()+'.mp4');
      try {
        await encode(asset,temp,signal,outputEdge,retime,{fps,hdrMode});
        signal.throwIfAborted();
        if (await fingerprint(asset.path,variant)!==key) return null;
        signal.throwIfAborted();
        await fs.rename(temp,file);
        return await budget.track(dir,file) ? file : null;
      } finally { await fs.rm(temp,{force:true}).catch(()=>{}); }
    },background,order);
  }
  function clear() {
    return serializeChange(async () => {
      warmScope.abort();
      metadataEpoch++;
      musicReads.reset();
      await resetProxies();
      await Promise.allSettled([...pending.values()]);
      await budget.clear(state.location);
      await atomicWrite(path.join(meta,'last-boot.json'),JSON.stringify(await bootTime()));
      return view();
    });
  }
  async function preload(references) {
    const boot=await bootTime(), marker=path.join(meta,'last-boot.json');
    const last=await fs.readFile(marker,'utf8').then(JSON.parse).catch(()=>null);
    if (sameBoot(last,boot)) {
      // Upgrade legacy uptime markers. Keep the latest fallback estimate after a clock adjustment.
      if (boot?.event && (boot.event!==last?.event || Math.abs(boot.time-last.time)>=5000)) {
        await atomicWrite(marker,JSON.stringify(boot));
      }
      return false;
    }
    const signal=warmScope.signal, seen=new Set();
    for await (const row of references()) {
      signal.throwIfAborted();
      const useProxy=row.proxyEnabled ?? true;
      const key=JSON.stringify([row.kind,row.path,useProxy,row.fps]);
      if(seen.has(key)) continue;
      seen.add(key);
      try {
        const asset=await inspectCached(row.path,row.kind,{signal});
        if(asset.kind==='video') {
          await poster(asset,{signal});
          signal.throwIfAborted();
          if(useProxy || asset.hdr || asset.vfr) await proxy(asset,{background:true,fps:row.fps,original:!useProxy});
        }
      } catch { signal.throwIfAborted(); } // Other drafts may still have available media.
    }
    signal.throwIfAborted();
    await atomicWrite(marker,JSON.stringify(boot));
    return true;
  }
  function close() { closing=true;musicReads.reset();lifetime.abort();warmScope.abort();void resetProxies(); }
  return {view,settledSettings,change,clear,inspectCached,musicLoudness,resetMusicReads:musicReads.reset,poster,proxy,preload,cancelTimeline,close,get settings(){return {...state};}};
}
module.exports={createPerformanceCache,readPerformance};
