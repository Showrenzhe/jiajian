'use strict';

(() => {
  const byId = id => document.getElementById(id);
  const frame = document.querySelector('.app-frame');
  const bar = document.querySelector('.titlebar');
  const menu = byId('studio-command-menu');
  const menus = [...bar.querySelectorAll('[data-menu]')];
  const isStudio = () => frame.dataset.mode === 'montage';
  const item = (title, target, key = '', studio = false) => ({ title, target, key, studio });
  const studioItem = (title, target, key) => item(title, target, key, true);
  const fileItems = [
    item('新建剪辑', 'home-create'), item('打开工程…', 'home-open-project'), studioItem('保存工程', 'quick-save'),
    studioItem('工程另存为…', 'save-project'), null, studioItem('导入素材…', 'material-import-files'),
    studioItem('生成组合预览', 'prepare-preview'), studioItem('预览与导出…', 'studio-export'), null, item('返回首页', 'title-home'),
  ];
  const groups = {
    file: fileItems,
    edit: [studioItem('撤销', 'track-undo', 'Ctrl+Z'), studioItem('重做', 'track-redo', 'Ctrl+Y'), null,
      studioItem('在播放头分割', 'timeline-piece-split'), studioItem('移除所选片段', 'timeline-piece-remove'),
      studioItem('新增分镜', 'add-shot'), null, item('快捷键…', 'cut-shortcuts-entry')],
    view: [item('命令面板…', 'command-palette-entry', 'Ctrl+K'), item('切换导航侧栏', 'nav-toggle', 'Ctrl+\\'),
      studioItem('分镜轨道', 'timeline-tracks-tab'), studioItem('批量预览', 'timeline-batch-tab'), null,
      item('设置…', 'app-settings'), item('帮助…', 'editing-help-entry'), item('软件更新…', 'software-update-entry')],
  };
  let active;
  function buttonFor(entry) {
    if (entry.target === 'quick-save') return { disabled: !window.editorCommands?.get('quick-save')?.when(), click: () => window.editorCommands.execute('quick-save') };
    return byId(entry.target);
  }
  function runFrom(anchor, target) {
    anchor.focus({ preventScroll:true });
    if (target.id === 'cut-shortcuts-entry') {
      window.editorCommands.execute('settings.shortcuts',{target:anchor});
    } else target.click();
    const dialog = document.querySelector('dialog:modal');
    if (dialog) dialog.addEventListener('close', () => queueMicrotask(() => {
      if (anchor.checkVisibility() && !document.querySelector('dialog:modal')) anchor.focus({preventScroll:true});
    }), {once:true});
  }
  function entries(name) {
    if (name !== 'panels') return groups[name];
    const preset = byId('panel-layout-preset');
    const result = [studioItem(byId('panel-layout-toggle')?.textContent || '调整布局', 'panel-layout-toggle'), studioItem('恢复默认布局（Concat）', 'panel-layout-reset'), null];
    for (const option of [...(preset?.options || [])].filter(option => option.value)) {
      result.push({ title: option.text, preset: option.value, studio: true });
    }
    return result;
  }
  function open(trigger, keyboard = false) {
    const choices = entries(trigger.dataset.menu);
    const nodes = [];
    for (const choice of choices) {
      if (!choice) {
        const divider = document.createElement('hr');
        divider.setAttribute('role', 'separator');
        nodes.push(divider);
        continue;
      }
      const button = document.createElement('button');
      const control = choice.preset ? byId('panel-layout-preset') : buttonFor(choice);
      button.type = 'button';
      button.setAttribute('role','menuitem');
      if (choice.target) button.dataset.command = choice.target;
      button.textContent = choice.title;
      button.disabled = (choice.studio && !isStudio()) || !control || control.disabled;
      const shortcut = choice.target === 'quick-save' ? window.cutShortcuts.labelFor('quick-save') : choice.key;
      if (shortcut) {
        const kbd = document.createElement('kbd');
        kbd.textContent = shortcut;
        button.append(kbd);
      }
      button.addEventListener('click', () => {
        menu.hidePopover();
        trigger.focus({ preventScroll: true });
        if (choice.preset) {
          control.value = choice.preset;
          control.dispatchEvent(new Event('change', { bubbles: true }));
        } else runFrom(trigger,control);
      });
      nodes.push(button);
    }
    menu.replaceChildren(...nodes);
    menu.setAttribute('aria-label', trigger.textContent.trim() || trigger.getAttribute('aria-label'));
    active?.setAttribute('aria-expanded','false');
    active = trigger;
    active.setAttribute('aria-expanded','true');
    const rect = trigger.getBoundingClientRect();
    menu.style.left = Math.max(4, Math.min(innerWidth - 224, rect.left)) + 'px';
    menu.style.top = rect.bottom + 2 + 'px';
    menu.showPopover({source:trigger});
    if (keyboard) menu.querySelector('button:enabled')?.focus();
  }
  for (const trigger of menus) {
    trigger.addEventListener('click', () => {
      if (active === trigger && menu.matches(':popover-open')) menu.hidePopover();
      else open(trigger, true);
    });
    trigger.addEventListener('pointerenter', () => {
      if (menu.matches(':popover-open') && active !== trigger) open(trigger);
    });
    trigger.addEventListener('keydown', event => {
      if (event.key !== 'ArrowDown') return;
      event.preventDefault();
      open(trigger, true);
    });
  }
  menu.addEventListener('toggle', event => {
    if (event.newState === 'closed') { active?.setAttribute('aria-expanded','false'); active = null; }
  });
  menu.addEventListener('keydown', event => {
    const buttons = [...menu.querySelectorAll('button:enabled')];
    const idx = buttons.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      menu.hidePopover();
      active?.focus();
    } else if (['ArrowDown', 'ArrowUp','Home','End'].includes(event.key)) {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (idx + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    } else if (['ArrowLeft','ArrowRight'].includes(event.key)) {
      event.preventDefault();
      const visible = menus.filter(button => button.checkVisibility());
      open(visible[(visible.indexOf(active) + (event.key === 'ArrowLeft' ? -1 : 1) + visible.length) % visible.length], true);
    }
  });
  byId('studio-export').addEventListener('click', () => {
    if (typeof window.openConcatExport === 'function') window.openConcatExport();
    else byId('export-settings-entry').click();
  });
  for (const [id,title] of [['studio-panels','面板布局'],['studio-export','预览与导出']]) {
    const button = byId(id);
    window.editorCommands.register({id,title,group:'workspace',when:isStudio,run:() => button.click()});
    button.dataset.commandId = id;
    button.setAttribute('aria-label',title);
  }
  const status = byId('workbench-project-label');
  bar.insertBefore(status, byId('studio-panels'));
  bar.append(byId('studio-panels'), byId('app-settings'), byId('studio-export'));
  const notice = byId('notice');
  let timer;
  new MutationObserver(() => {
    clearTimeout(timer);
    const persistent = /失败|不能|无法|错误|缺失|不可用/.test(notice.textContent);
    notice.toggleAttribute('data-persistent', persistent);
    notice.toggleAttribute('data-announce', !notice.hidden && Boolean(notice.textContent.trim()));
    if (!persistent) timer = setTimeout(() => notice.removeAttribute('data-announce'), 4200);
  }).observe(notice,{attributes:true,attributeFilter:['hidden'],childList:true,subtree:true,characterData:true});

  // A project's launch actions stay in the same place while the project grid scrolls.
  const nav = byId('workspace-navigation');
  const homeActions = document.querySelector('.home-hero-actions');
  nav.prepend(homeActions);
  const tools = byId('home-local-tools');
  const features = document.querySelector('.nav-more');
  const more = document.createElement('details');
  more.className = 'studio-more';
  const summary = document.createElement('summary');
  summary.textContent = '更多工作区';
  more.append(summary, features);
  nav.append(tools, more);
  const links = document.createElement('div');
  links.className = 'studio-home-links';
  for (const [target, label, symbol] of [['command-palette-entry','命令面板','icon-search'],['editing-help-entry','使用帮助','icon-film'],['cut-shortcuts-entry','快捷键','icon-keyboard'],['software-update-entry','版本与更新','icon-import']]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.innerHTML = '<svg class="ui-icon" aria-hidden="true"><use href="#' + symbol + '"></use></svg>';
    button.dataset.command = target;
    button.append(label);
    button.addEventListener('click', () => runFrom(button,byId(target)));
    links.append(button);
  }
  nav.append(links);

  const materialPane = byId('materials-pane');
  const libraryHead = materialPane.querySelector('.panel-heading');
  const library = document.createElement('div');
  const rail = document.createElement('nav');
  const content = document.createElement('div');
  const tabs = document.createElement('nav');
  library.className = 'studio-library';
  rail.className = 'studio-library-rail';
  content.className = 'studio-library-content';
  tabs.className = 'studio-library-tabs';
  rail.setAttribute('aria-label', '素材分类');
  tabs.setAttribute('aria-label', '资源与工具');
  function control(label, symbol, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = label;
    if (symbol) button.innerHTML = '<svg class="ui-icon" aria-hidden="true"><use href="#' + symbol + '"></use></svg>';
    button.append(label);
    button.addEventListener('click',action);
    return button;
  }
  function filter(kind) {
    materialPane.dataset.kind = kind;
    for (const button of rail.querySelectorAll('[data-kind]')) button.setAttribute('aria-pressed',String(button.dataset.kind === kind));
    for (const button of tabs.querySelectorAll('[data-kind]')) button.setAttribute('aria-pressed',String(button.dataset.kind === (kind === 'audio' ? 'audio' : 'all')));
    byId('material-search').dispatchEvent(new Event('input',{bubbles:true}));
  }
  for (const [name, symbol, kind, target] of [
    ['素材','icon-film','all'],['音频','icon-audio','audio'],['文字','icon-rows',null,'timeline-text-tools'],
    ['字幕','icon-scene',null,'inspector-tab-subtitles'],['包装','icon-layers',null,'timeline-text-groups'],
  ]) {
    const button = control(name, symbol, () => { if (kind) filter(kind); else byId(target).click(); });
    if (kind) { button.dataset.kind = kind; button.setAttribute('aria-pressed',String(kind === 'all')); }
    if (target) {
      const original = byId(target);
      const sync = () => { button.disabled = original.disabled; };
      new MutationObserver(sync).observe(original,{attributes:true,attributeFilter:['disabled']});
      sync();
    }
    tabs.append(button);
  }
  libraryHead.prepend(tabs);
  const scope = document.createElement('details');
  scope.className = 'studio-library-scope';
  const scopeLabel = document.createElement('summary');
  scopeLabel.textContent = '素材目录';
  scope.append(scopeLabel,materialPane.querySelector('.subproject-picker'));
  rail.append(scope);
  for (const [kind,label] of [['all','全部素材'],['video','视频'],['audio','音频'],['image','图片']]) {
    const button = control(label,null,() => filter(kind));
    button.dataset.kind = kind;
    button.setAttribute('aria-pressed',String(kind === 'all'));
    rail.append(button);
  }

  const moreTools = document.createElement('details');
  moreTools.className = 'studio-library-tools';
  const moreLabel = document.createElement('summary');
  moreLabel.textContent = '素材工具';
  moreTools.append(moreLabel, byId('material-folder-import'), byId('material-audio-open'));
  rail.append(moreTools);
  for (const node of [...materialPane.children]) {
    if (node !== libraryHead && !node.matches('.panel-layout-handle,.panel-move-access')) content.append(node);
  }
  library.append(rail,content);
  materialPane.append(library);
  window.mountStudioSettings = function mountSettings(dialog) {
    const form = dialog.querySelector('form');
    const body = dialog.querySelector('.cloud-settings-body');
    const nav = document.createElement('nav');
    nav.className = 'studio-settings-pages';
    nav.setAttribute('aria-label','设置分类');
    body.before(nav);
    const separator = document.createElement('div');
    separator.className = 'studio-settings-separator';
    separator.tabIndex = 0;
    separator.setAttribute('role','separator');
    separator.setAttribute('aria-label','设置分类宽度');
    separator.setAttribute('aria-orientation','vertical');
    separator.setAttribute('aria-valuemin','128');
    separator.setAttribute('aria-valuemax','336');
    let navWidth = 168, resizing;
    function setWidth(value) {
      navWidth = Math.max(128, Math.min(336, value));
      form.style.setProperty('--studio-nav-width',navWidth+'px');
      separator.setAttribute('aria-valuenow',Math.round(navWidth));
    }
    setWidth(navWidth);
    separator.addEventListener('pointerdown',event => {
      if (event.button !== 0) return;
      event.preventDefault();
      separator.focus();
      separator.setPointerCapture(event.pointerId);
      resizing = {id:event.pointerId,x:event.clientX,width:navWidth};
    });
    function dragWidth(event, commit = false) {
      if (resizing?.id !== event.pointerId) return;
      const value = resizing.width + event.clientX - resizing.x;
      cancelAnimationFrame(resizing.frame);
      if (commit) { setWidth(value); resizing = undefined; }
      else resizing.frame = requestAnimationFrame(() => setWidth(value));
    }
    separator.addEventListener('pointermove',event => dragWidth(event));
    separator.addEventListener('pointerup',event => dragWidth(event,true));
    function cancelResize() {
      if (!resizing) return;
      cancelAnimationFrame(resizing.frame);
      setWidth(resizing.width);
      resizing = undefined;
    }
    separator.addEventListener('pointercancel',cancelResize);
    separator.addEventListener('lostpointercapture',cancelResize);
    separator.addEventListener('keydown',event => {
      if (event.key === 'Escape' && resizing) {
        event.preventDefault(); event.stopPropagation(); cancelResize();
      } else if (['Home','End','ArrowLeft','ArrowRight'].includes(event.key)) {
        event.preventDefault();
        setWidth(event.key === 'Home' ? 128 : event.key === 'End' ? 336 : navWidth + (event.key === 'ArrowLeft' ? -8 : 8));
      }
    });
    nav.after(separator);

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'studio-settings-close';
    close.setAttribute('aria-label', '关闭设置');
    close.textContent = '×';
    close.addEventListener('click', () => byId('cloud-settings-cancel').click());
    dialog.querySelector('.cloud-settings-heading').append(close);
    const shortcuts = document.createElement('button');
    shortcuts.type = 'button';
    shortcuts.id = 'studio-shortcuts-settings';
    shortcuts.textContent = '自定义剪辑快捷键…';
    shortcuts.addEventListener('click', () => window.cutShortcuts.openSettings(shortcuts));
    body.append(shortcuts);
    const layouts = document.createElement('div');
    layouts.id = 'studio-layout-settings';
    const layoutLabel = document.createElement('label');
    layoutLabel.textContent = '剪辑台布局';
    const layoutSelect = document.createElement('select');
    const actual = byId('panel-layout-preset');
    layoutSelect.append(new Option('当前布局',''), new Option('Concat 复刻布局（默认）','default'));
    for (const option of actual.options) if (option.value) layoutSelect.append(new Option(option.text,option.value));
    layoutSelect.addEventListener('change', () => {
      if (layoutSelect.value === 'default') byId('panel-layout-reset').click();
      else { actual.value = layoutSelect.value; actual.dispatchEvent(new Event('change',{bubbles:true})); }
    });
    layoutLabel.append(layoutSelect);
    layouts.append(layoutLabel);
    body.append(layouts);
    const pages = [
      ['general', '通用', ['auto-speed-settings','app-export-settings']],
      ['appearance', '外观', ['appearance-settings']],
      ['performance','性能与代理',['performance-settings']],
      ['layout','工作台布局',['studio-layout-settings']],
      ['shortcuts','快捷键',['studio-shortcuts-settings']],
      ['voice','配音服务',[]],
      ['about','版本与授权',['update-settings-entry','license-settings']],
    ];
    for (const field of body.children) {
      const section = pages.find(([, , ids]) => ids.includes(field.id));
      field.dataset.settingsPage = section?.[0] || 'voice';
    }
    function show(page) {
      form.dataset.section = page;
      for (const element of body.children) element.classList.toggle('studio-page-inactive',element.dataset.settingsPage !== page);
      for (const button of nav.children) button.setAttribute('aria-current',button.dataset.page === page ? 'page' : 'false');
      if (page === 'layout') {
        layoutSelect.disabled = !isStudio();
        layoutSelect.title = isStudio() ? '' : '进入剪辑台后可以更改布局';
        layoutSelect.value = actual.value || (byId('panel-layout-reset').disabled ? 'default' : '');
      }
      if (page === 'performance') byId('performance-settings').open = true;
      if (page === 'about') byId('license-settings').open = true;
      body.scrollTop = 0;
    }
    for (const [key, title] of pages) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.page = key;
      button.textContent = title;
      button.addEventListener('click', () => show(key));
      nav.append(button);
    }
    function sync() {
      const global = dialog.open && !byId('appearance-settings').hidden;
      if (!dialog.open) return;
      dialog.toggleAttribute('data-studio-settings', global);
      if (global) { show('general'); nav.firstElementChild.focus({ preventScroll:true }); }
      else for (const element of body.children) element.classList.remove('studio-page-inactive');
    }
    new MutationObserver(sync).observe(dialog,{attributes:true,attributeFilter:['open']});
  };
})();
