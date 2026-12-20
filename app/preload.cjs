// 앱 화면(창)에만 붙는 통로. 관리자센터 화면에는 붙지 않는다.
// 화면은 여기 있는 세 가지 요청만 메인 프로세스에 보낼 수 있다.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kcb', {
  status: () => ipcRenderer.invoke('status'),
  view: (arg) => ipcRenderer.invoke('view', arg),
  act: (name, payload) => ipcRenderer.invoke('act', name, payload),
  onStatus: (fn) => ipcRenderer.on('status', (_event, status) => fn(status)),
  onChanged: (fn) => ipcRenderer.on('changed', () => fn()),
});
