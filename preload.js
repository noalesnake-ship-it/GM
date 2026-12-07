'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const inv = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const EVENTS = new Set(['cmd', 'toast', 'win:state', 'config:changed', 'upd:progress', 'upd:downloaded', 'upd:error', 'upd:available', 'assist:event']);

contextBridge.exposeInMainWorld('gm', {
  getConfig: inv('cfg:get'),
  patchConfig: inv('cfg:patch'),
  info: inv('app:info'),
  scanSteam: inv('lib:steam'),
  scanXbox: inv('lib:xbox'),
  libraryDefaults: inv('lib:defaults'),
  launch: inv('launch'),
  icon: inv('icon'),
  pick: inv('pick'),
  scanMusic: inv('music:scan'),
  media: inv('media'),
  stats: inv('stats'),
  playtime: inv('playtime'),
  win: inv('win'),
  returnToWindows: inv('desk:returnToWindows'),
  uninstall: inv('uninstall'),
  checkContent: inv('upd:content'),
  checkApp: inv('upd:app'),
  downloadApp: inv('upd:download'),
  installApp: inv('upd:install'),
  importPack: inv('upd:import'),
  assist: {
    ask: inv('assist:ask'), run: inv('assist:run'), audio: inv('assist:audio'), info: inv('assist:info'),
    configure: inv('assist:configure'), pair: inv('assist:pair'), link: inv('assist:link'), remote: inv('assist:remote'),
    key: inv('assist:key'), test: inv('assist:test'),
  },
  on(channel, cb) {
    if (!EVENTS.has(channel)) return () => {};
    const fn = (_e, payload) => cb(payload);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  },
});
