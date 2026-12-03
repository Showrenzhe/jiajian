'use strict';

// Only the two nearest cuts keep decoders. Remaining shots prepare their
// reusable media files one at a time, in playback order.
(function () {
  function createTimelinePreload({rateFor,priority,prepare,cancel,decode,seek,release}) {
    let pictures=[], records=new Map(), pending=new Set(), nearest=[], running=false;
    let active;
    const decoders=new Map();
    const keys=new WeakMap();
    function sourceKey(entry) {
      if(!keys.has(entry)) keys.set(entry,JSON.stringify([entry.asset.id,rateFor(entry)]));
      return keys.get(entry);
    }
    const cutKey=entry=>JSON.stringify([entry.asset.id,entry.lane,entry.start,entry.source,entry.rate]);

    function syncDecoders() {
      const keep=new Set(nearest.map(slot=>cutKey(slot.entry)));
      for(const [key,slot] of decoders) if(!keep.has(key)) {
        release(slot.item);decoders.delete(key);
      }
      for(const {entry,at} of nearest) {
        const key=cutKey(entry), record=records.get(sourceKey(entry));
        const source=record?.source, slot=decoders.get(key);
        if(!slot || slot.source!==source || slot.item.asset!==entry.asset) {
          if(slot) release(slot.item);
          decoders.set(key,{source,item:decode(entry,source)});
        }
        seek(entry,decoders.get(key).item,at);
      }
    }
    async function drain() {
      if(running) return;
      running=true;
      try {
        while(pending.size) {
          const [record]=pending;
          pending.delete(record);
          if(record.started) continue;
          record.started=true;
          active=record;
          try { record.source=await prepare(record.asset,record.rate) || undefined; }
          catch { /* The source video remains playable. */ }
          record.finished=true;
          if(records.get(record.key)===record && record.source) syncDecoders();
        }
      } finally { running=false;active=undefined; }
    }
    function position(time,paused) {
      // A stopped playhead at the exclusive end restarts from the beginning.
      const playhead=pictures.some(entry=>entry.end>time) ? time : 0;
      const future=pictures.filter(entry=>entry.start>playhead);
      const visibleAt=at=>pictures.reduce((top,entry)=>entry.start<=at && entry.end>at &&
        (!top || priority(entry)>=priority(top)) ? entry : top,undefined);
      const first=visibleAt(playhead) ?? (future.length && visibleAt(future[0].start));
      let second,cutTime;
      if(first) {
        const crossing=future.find(entry=>entry.start>first.start && entry.start<first.end && priority(entry)>=priority(first));
        cutTime=crossing?.start ?? first.end;
        second=visibleAt(cutTime);
        if(!second) {
          const later=future.find(entry=>entry.start>=first.end);
          if(later) {cutTime=later.start;second=visibleAt(cutTime);}
        }
      }
      nearest=[];
      if(paused && first) nearest.push({entry:first,at:Math.max(playhead,first.start)});
      if(paused && second) nearest.push({entry:second,at:cutTime});
      syncDecoders();
      pending=new Set();
      for(const entry of [first,second,...future,...pictures]) {
        if(!entry) continue;
        const record=records.get(sourceKey(entry));
        if(!record.started) pending.add(record);
      }
      void drain();
    }
    function update(plan,time,paused) {
      pictures=plan.filter(entry=>entry.visual && !entry.layer && entry.asset?.kind==='video');
      const next=new Map();
      for(const entry of pictures) {
        const key=sourceKey(entry), existing=next.get(key) ?? records.get(key);
        next.set(key,existing?.asset===entry.asset ? existing : {key,asset:entry.asset,rate:rateFor(entry)});
      }
      records=next;
      if(active && next.get(active.key)!==active) {
        cancel?.();active=undefined;
      }
      position(time,paused);
    }
    function take(entry) {
      if(!entry.visual || entry.layer || entry.asset.kind!=='video') return;
      const key=cutKey(entry), slot=decoders.get(key);
      if(slot?.item.asset!==entry.asset) return;
      decoders.delete(key);
      nearest=nearest.filter(slot=>cutKey(slot.entry)!==key);
      return slot.item;
    }
    return {update,position,take,source:entry=>records.get(sourceKey(entry))?.source,
      preparing:entry=>{const record=records.get(sourceKey(entry));return pending.has(record) || (record?.started && !record.finished);},
      invalidate(entry,source) {
        const record=records.get(sourceKey(entry));
        if(record && record.source===source) {record.source=undefined;record.started=record.finished=false;}
      },
      clear:()=>update([],0,false)};
  }
  if(typeof module==='object' && module.exports) module.exports={createTimelinePreload};
  else window.createTimelinePreload=createTimelinePreload;
})();
