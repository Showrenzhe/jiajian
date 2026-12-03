'use strict';

(() => {
  const key = 'jiajian.text-presets.v1';
  const base = {font:'yahei', outlineWidth:1, outlineColor:'#000000', background:false, backgroundColor:'#000000',
    backgroundOpacity:.55, shadow:false, shadowColor:'#000000', shadowX:2, shadowY:3};
  const fonts = {yahei:['微软雅黑','Microsoft YaHei'],bold:['微软雅黑粗体','Microsoft YaHei'],heiti:['黑体','SimHei'],
    song:['宋体','SimSun'],kai:['楷体','KaiTi'],fang:['仿宋','FangSong'],arial:['Arial','Arial']};
  const captionFaces = new Map();
  for (const {id,file,weight=400,style='normal'} of window.bundledCaptionFonts) {
    const family = 'Jiajian Caption ' + id;
    document.fonts.add(new FontFace(family, 'url("./fonts/' + file + '")', {display:'swap',weight:String(weight),style}));
    captionFaces.set(id, family);
  }
  function previewFamily(id) {
    return captionFaces.get(id) ?? (fonts[id] ?? fonts.yahei)[1];
  }
  const builtIn = [
    {name:'简洁白字', style:base, color:'#ffffff', fontSize:48},
    {name:'描边标题', style:{...base,font:'bold',outlineWidth:5}, color:'#ffda57', fontSize:72},
    {name:'深底字幕', style:{...base,outlineWidth:0,background:true,backgroundOpacity:.72},color:'#ffffff',fontSize:48},
    {name:'投影文字', style:{...base,font:'bold',outlineWidth:0,shadow:true,shadowX:5,shadowY:5},color:'#ffffff',fontSize:56},
  ];
  function el(tag, txt) {
    const node = document.createElement(tag);
    if (txt !== undefined) node.textContent = txt;
    return node;
  }
  function saved() {
    try { const items = JSON.parse(localStorage.getItem(key)); return Array.isArray(items) ? items.filter((v)=>v?.name && v.style) : []; }
    catch { return []; }
  }
  window.previewTextAppearance = (node, style, color, factor = .4) => {
    const s = {...base,...style};
    const family = previewFamily(s.font);
    const fallback = captionFaces.has(s.font) ? 'Jiajian Caption Fallback' : 'Microsoft YaHei';
    node.style.fontFamily = '"'+family+'","'+fallback+'",sans-serif';
    node.style.fontWeight = s.font==='bold' ? '700' : '400';
    node.style.color = color;
    const length=value=>typeof factor==='string' ? 'calc('+value+' * '+factor+')' : value*factor+'px';
    node.style.webkitTextStroke = length(s.outlineWidth)+' '+s.outlineColor;
    node.style.paintOrder = 'stroke fill';
    node.style.backgroundColor = s.background ? s.backgroundColor+Math.round(s.backgroundOpacity*255).toString(16).padStart(2,'0') : 'transparent';
    node.style.textShadow = s.shadow ? length(s.shadowX)+' '+length(s.shadowY)+' 0 '+s.shadowColor : 'none';
  };

  // Timed text in the draft player uses the same typefaces and stroke treatment as the inspector.
  const textObservers=new WeakMap();
  window.unmountDraftText=node=>{
    textObservers.get(node)?.disconnect();
    node.remove();
  };
  window.mountDraftText = (entry, frame) => {
    const style=entry.appearance, layer=style.kind==='text';
    const custom=layer || style.position==='custom';
    const align=custom?'center':style.align ?? 'center', position=style.position ?? 'bottom';
    const node=el('div');
    node.className='draft-text-overlay';
    const automatic = !layer && style.layout?.mode === 'auto';
    const captionSize = 'var(--draft-caption-size, '+(style.size ?? 18)+')';
    const unit=automatic ? '(1cqmin / 3.84)' : layer ? '(1cqh / 10.8)' : '(1cqh / 2.88)';
    window.previewTextAppearance(node,layer?style.textStyle:style,layer?style.color ?? '#ffffff':style.textColor ?? '#ffffff',unit);
    const margin=(style.margin ?? 16)/288*100;
    const x=custom ? (layer?(style.x ?? .5)*100:style.x ?? 50) : align==='left'?margin:align==='right'?100-margin:50;
    const y=custom ? (layer?(style.y ?? .5)*100:style.y ?? 85) : position==='top'?margin:position==='middle'?50:100-margin;
    const dx=align==='left'?0:align==='right'?-100:-50;
    const dy=custom || position==='middle'?-50:position==='top'?0:-100;
    Object.assign(node.style,{left:x+'%',top:y+'%',textAlign:align,
      transform:'translate('+dx+'%, '+dy+'%) rotate('+(style.rotation ?? 0)+'deg)',
      opacity:String(style.opacity ?? 1),
      fontSize:layer ? (style.fontSize ?? 48)*(style.scale ?? 1)/10.8+'cqh' : 'calc('+captionSize+' * 1cqh / 2.88)'});
    if (automatic) {
      // Container units follow a resized player. Percentages in translate refer to the text block.
      const edge = (style.margin ?? 16)/3.84+'cqmin';
      const anchorX = custom ? (style.x ?? 50)+'cqw' : align==='left' ? edge : align==='right' ? '100cqw - '+edge : '50cqw';
      const anchorY = custom ? (style.y ?? 85)+'cqh' : position==='top' ? edge : position==='bottom' ? '100cqh - '+edge : '50cqh';
      const stroke = (style.outlineWidth ?? 2)/3.84+'cqmin';
      const place = (anchor,shift,axis) => {
        const value = 'calc('+anchor+' + '+shift+'%)';
        return style.layout.safeArea ? 'clamp(calc(10cq'+axis+' + '+stroke+'), '+value+', calc(90cq'+axis+' - 100% - '+stroke+'))' : value;
      };
      const family = previewFamily(style.font);
      Object.assign(node.style,{left:'0',top:'0',fontFamily:'"'+family+'","Jiajian Caption Fallback",sans-serif',
        textAlign:style.align ?? 'center',fontSize:'calc('+captionSize+' * 1cqmin / 3.84 * var(--caption-fit, 1))',
        webkitTextStrokeWidth:'calc('+stroke+' * var(--caption-fit, 1))', transform:'translate('+place(anchorX,dx,'w')+', '+place(anchorY,dy,'h')+')',
        maxWidth:'none',whiteSpace:'pre',overflowWrap:'normal'});
    }
    if(!layer) {
      if(style.bold) node.style.fontWeight='700';
      if(style.italic) node.style.fontStyle='italic';
      if(style.underline) node.style.textDecoration='underline';
      node.style.letterSpacing=automatic ? 'calc('+((style.spacing ?? 0)/3.84)+'cqmin * var(--caption-fit, 1))' : 'calc('+(style.spacing ?? 0)+' * '+unit+')';
    }
    let offset=0;
    const marks=(entry.highlights ?? []).filter(mark=>mark.word);
    while(offset<entry.text.length) {
      let at=entry.text.length, picked;
      for(const mark of marks) {
        const match=entry.text.indexOf(mark.word,offset);
        if(match>=0 && (match<at || match===at && mark.word.length>(picked?.word.length ?? 0))) {at=match;picked=mark;}
      }
      node.append(entry.text.slice(offset,at));
      if(!picked) break;
      const word=el('b',picked.word);word.style.color=picked.color;node.append(word);
      offset=at+picked.word.length;
    }
    frame.append(node);
    if (automatic && style.layout.safeArea) {
      // ResizeObserver delivers computed sizes after layout, including late font
      // replacement. Repeated scrubs never synchronously lay out the timeline.
      let frameBox,textBox,currentScale=1;
      const observer=new ResizeObserver(changes=>{
        for(const {target,contentRect} of changes) {
          if(target===frame) frameBox=contentRect; else textBox=contentRect;
        }
        if(!frameBox?.width || !textBox?.width || !textBox.height) return;
        const stroke=2*(style.outlineWidth ?? 2)*Math.min(frameBox.width,frameBox.height)/384;
        const factor=Math.min((frameBox.width*.8-stroke)/textBox.width,(frameBox.height*.8-stroke)/textBox.height);
        // Reset to natural size when it fits; leave a small margin for font rounding.
        const next=factor*currentScale>=1 ? 1 : Math.max(.01,factor*currentScale*.98);
        if(Math.abs(next-currentScale)>.01) {
          currentScale=next;
          node.style.setProperty('--caption-fit',String(next));
        }
      });
      observer.observe(frame);
      observer.observe(node);
      textObservers.set(node,observer);
    }
    return node;
  };

  window.createTextPresets = (initial, bindings = {}) => {
    const root = el('details'); root.className = 'text-presets';
    root.append(el('summary','字体、描边与样式预设'));
    const body = el('div'); root.append(body);
    const controls = {};
    function field(label, input, parent=body) {
      const row = el('label'); row.append(el('span',label), input); parent.append(row);
      return input;
    }
    function control(id, name, type, min, max, step) {
      const node = el(type==='select'?'select':'input'); node.dataset.textStyle = id;
      if (type !== 'select') node.type = type;
      for (const [attr,val] of Object.entries({min,max,step})) if (val!==undefined) node[attr]=val;
      controls[id] = field(name,node);
      return node;
    }
    const font = control('font','字体','select');
    for (const [id,[label]] of Object.entries(fonts)) font.add(new Option(label,id));
    control('outlineWidth','描边宽度','number',0,24,1);
    control('outlineColor','描边颜色','color');
    control('background','显示底色','checkbox');
    control('backgroundColor','底色','color');
    control('backgroundOpacity','底色不透明度','number',0,1,.01);
    control('shadow','显示阴影','checkbox');
    control('shadowColor','阴影颜色','color');
    control('shadowX','阴影水平偏移','number',-40,40,1);
    control('shadowY','阴影垂直偏移','number',-40,40,1);
    const sampleArea = el('div'); sampleArea.className='text-preset-sample';
    const sample = el('span'); sampleArea.append(sample); body.append(sampleArea);
    function read() {
      return Object.fromEntries(Object.entries(controls).map(([id,node])=>[id,
        node.type==='checkbox' ? node.checked : node.type==='number' ? node.valueAsNumber : node.value]));
    }
    function refresh() {
      const style = read();
      for (const id of ['backgroundColor','backgroundOpacity']) controls[id].disabled = !style.background;
      for (const id of ['shadowColor','shadowX','shadowY']) controls[id].disabled = !style.shadow;
      sample.textContent = bindings.text?.value.trim().slice(0,90) || '佳剪 · 文字样式';
      sample.style.fontSize=Math.max(10,Math.min(54,Number(bindings.fontSize?.value || 48)*.5))+'px';
      window.previewTextAppearance(sample,style,bindings.color?.value || '#ffffff');
    }
    function setStyle(value) {
      for (const [id,val] of Object.entries({...base,...value})) {
        const node=controls[id]; if (!node) continue;
        if (node.type==='checkbox') node.checked=val; else node.value=val;
      }
      refresh();
    }
    setStyle(initial);
    for (const node of Object.values(controls)) node.addEventListener('input',refresh);
    for (const node of Object.values(bindings)) node?.addEventListener('input',refresh);
    const select = field('应用预设',el('select'));
    const name = field('自定义预设名',el('input')); name.maxLength=48;
    name.placeholder='输入名称以保存当前样式与位置';
    const actions=el('div'); actions.className='sequence-caption-tools'; body.append(actions);
    const save=el('button','保存为预设'), remove=el('button','删除所选预设'), message=el('output');
    save.type=remove.type='button'; actions.append(save,remove); body.append(message);
    function populate(active='') {
      select.replaceChildren(new Option('选择预设',''));
      for(const [i,p] of builtIn.entries()) select.add(new Option(p.name,'built-'+i));
      for(const p of saved()) select.add(new Option('我的 · '+p.name,'user-'+p.name));
      select.value=active; remove.disabled=!active.startsWith('user-');
    }
    function update(items,selection,feedback) {
      try { localStorage.setItem(key,JSON.stringify(items)); populate(selection); message.textContent=feedback; }
      catch { message.textContent='本机无法保存预设，请检查可用存储空间。'; }
    }
    populate();
    select.onchange=()=>{
      const custom=select.value.startsWith('user-');
      const p=custom ? saved().find((item)=>item.name===select.value.slice(5)) : builtIn[select.value.slice(6)];
      remove.disabled=!custom;
      if (!p) return;
      name.value=custom ? p.name : '';
      for(const id of ['fontSize','color','x','y','scale']) if (p[id]!==undefined && bindings[id]) bindings[id].value=p[id];
      setStyle(p.style); message.textContent='';
    };
    save.onclick=()=>{
      if(!name.value.trim()) { name.focus(); message.textContent='请先填写预设名称。'; return; }
      if (!Object.values(controls).every((node)=>node.reportValidity())) return;
      const label=name.value.trim(), style=read();
      const preset={name:label,style};
      for(const id of ['fontSize','color','x','y','scale']) if (bindings[id]) {
        if (!bindings[id].reportValidity()) return;
        preset[id]=bindings[id].value;
      }
      const other=saved().filter((p)=>p.name!==label);
      update([...other,preset],'user-'+label,'已保存到本机。');
    };
    remove.onclick=()=>{
      if (!select.value.startsWith('user-')) return;
      update(saved().filter((p)=>p.name!==select.value.slice(5)),'','已删除预设。'); name.value='';
    };
    return {element:root,read};
  };
})();
