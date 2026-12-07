export function workerCall(worker,message,signal,transfer=[]) {
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const finish=(fn,value)=>{
      clearTimeout(timer);
      signal.removeEventListener('abort',abort);
      worker.onmessage=worker.onerror=null;
      fn(value);
    };
    const abort=()=>finish(reject,signal.reason);
    const timer=setTimeout(()=>finish(reject,Error('指纹本地计算超时。')),60000);
    signal.addEventListener('abort',abort,{once:true});
    worker.onerror=()=>finish(reject,Error('指纹引擎载入失败，请刷新页面后重试。'));
    worker.onmessage=({data})=>data.error?finish(reject,Error(data.error)):finish(resolve,data.result);
    worker.postMessage(message,transfer);
  });
}
