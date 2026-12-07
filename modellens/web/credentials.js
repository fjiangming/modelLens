'use strict';

window.BrowserKeys = (() => {
  const prefix = 'modelLens.credentials.v1.';
  const slot = (kind, id) => prefix + kind + '.' + id;
  const destination = cfg => [cfg.protocol || cfg.kind, cfg.url, cfg.pollUrl || ''];
  const storageError = '无法访问本浏览器的站点存储，请检查浏览器的存储设置。';

  function read(kind, cfg) {
    if (!cfg?.id) return '';
    let raw;
    try { raw = localStorage.getItem(slot(kind, cfg.id)); }
    catch { throw Error(storageError); }
    if (!raw) return '';
    let entry;
    try { entry = JSON.parse(raw); } catch { return ''; }
    return entry && typeof entry.key === 'string' &&
      JSON.stringify(entry.destination) === JSON.stringify(destination(cfg)) ? entry.key : '';
  }

  function write(kind, cfg, key) {
    try {
      if (key) localStorage.setItem(slot(kind, cfg.id), JSON.stringify({destination: destination(cfg), key}));
      else localStorage.removeItem(slot(kind, cfg.id));
    } catch { throw Error(storageError); }
  }

  function forRun(spec, selected, detectors) {
    const sources = spec.sources.filter(s => selected.includes(s.id));
    const local = selected.some(id => Object.hasOwn(detectors, id)) || sources.some(s => s.kind === 'rule');
    const remote = sources.filter(s => !['rule','modeltrace'].includes(s.kind));
    const bundle = {profile: Object.create(null), source: Object.create(null)};
    function add(kind, cfg) {
      const key = read(kind, cfg);
      if (cfg.requiresKey && !key) {
        const section = kind === 'profile' ? '模型连接' : '检测来源';
        throw Error('请先在「' + section + '」中填写「' + cfg.name + '」的 API 密钥。');
      }
      const entry = {destination: destination(cfg)};
      if (key) entry.key = key;
      if (kind === 'source') entry.forwardKey = cfg.forwardKey;
      bundle[kind][cfg.id] = entry;
    }
    if (local || remote.some(s => s.forwardKey)) add('profile', spec.profile);
    if (local && spec.baseline) add('profile', spec.baseline);
    for (const src of remote) add('source', src);
    return bundle;
  }

  function redactAttachment(item) {
    // Scrub free text here, before either the attachment or a saved key leaves the browser.
    const keys = new Set();
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const name = localStorage.key(i);
        if (!name?.startsWith(prefix)) continue;
        const entry = JSON.parse(localStorage.getItem(name));
        if (typeof entry?.key === 'string' && entry.key) keys.add(entry.key);
      }
    } catch { throw Error(storageError); }
    const longestFirst = [...keys].sort((a, b) => b.length - a.length);
    const mask = text => longestFirst.reduce((v, key) => v.split(key).join('[已隐藏]'), text);
    function scrub(value) {
      if (typeof value === 'string') return mask(value);
      if (Array.isArray(value)) return value.map(scrub);
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [mask(k), scrub(v)]));
      }
      return value;
    }
    return scrub(item);
  }
  return {read, write, forRun, redactAttachment};
})();
