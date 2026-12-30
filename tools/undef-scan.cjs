// 掃描 src/*.js：用到但整個專案都沒宣告、也不是瀏覽器內建的識別字。node --expose-internals undef.cjs <src>
const acorn=require('internal/deps/acorn/acorn/dist/acorn'), fs=require('fs'), path=require('path')
const dir=process.argv[2]
const B=new Set('window document CanvasRenderingContext2D console Math JSON Object Array String Number Boolean Date RegExp Map Set WeakMap WeakSet Promise Symbol Error TypeError RangeError Infinity NaN undefined isNaN isFinite parseInt parseFloat globalThis self navigator location history localStorage sessionStorage performance fetch Request Response Headers URL URLSearchParams Blob File FileReader Image Audio AudioContext webkitAudioContext OffscreenCanvas createImageBitmap ImageData Path2D DOMMatrix DOMPoint requestAnimationFrame cancelAnimationFrame setTimeout clearTimeout setInterval clearInterval queueMicrotask addEventListener removeEventListener dispatchEvent Event CustomEvent KeyboardEvent MouseEvent PointerEvent TouchEvent WebSocket Worker MessageChannel BroadcastChannel crypto TextEncoder TextDecoder Uint8Array Uint16Array Uint32Array Int8Array Int16Array Int32Array Float32Array Float64Array Uint8ClampedArray ArrayBuffer DataView BigInt Proxy Reflect Intl atob btoa encodeURIComponent decodeURIComponent encodeURI decodeURI escape unescape alert confirm prompt innerWidth innerHeight devicePixelRatio matchMedia getComputedStyle screen visualViewport MutationObserver ResizeObserver IntersectionObserver PerformanceObserver Node Element HTMLElement caches indexedDB requestIdleCallback structuredClone AbortController AbortSignal FormData Notification arguments eval speechSynthesis getSelection open close scrollTo isSecureContext MediaMetadata Function CSS name top parent origin module exports require process postMessage importScripts ServiceWorkerGlobalScope clients skipWaiting registration DOMParser XMLHttpRequest DecompressionStream CompressionStream setImmediate'.split(' '))
for(const f of fs.readdirSync(dir).filter(f=>f.endsWith('.js'))){
  const s=fs.readFileSync(path.join(dir,f),'utf8'); let ast; try{ast=acorn.parse(s,{ecmaVersion:'latest',sourceType:'module',locations:true,allowReturnOutsideFunction:true})}catch(e){try{ast=acorn.parse(s,{ecmaVersion:'latest',sourceType:'script',locations:true})}catch(e2){console.log(f,'parse',e2.message);continue}}
  const out=new Map()
  const pat=(p,add)=>{ if(!p)return; switch(p.type){case'Identifier':add(p.name);break;case'ObjectPattern':p.properties.forEach(q=>pat(q.type==='RestElement'?q.argument:q.value,add));break;case'ArrayPattern':p.elements.forEach(q=>pat(q,add));break;case'AssignmentPattern':pat(p.left,add);break;case'RestElement':pat(p.argument,add)}}
  const kids=(n)=>{const r=[];for(const k in n){if(k==='loc'||k==='type')continue;const v=n[k];if(Array.isArray(v))v.forEach(x=>x&&x.type&&r.push(x));else if(v&&v.type)r.push(v)}return r}
  const isFn=n=>/Function/.test(n.type)
  const hoistVar=(n,add)=>{ if(isFn(n))return; if(n.type==='VariableDeclaration'&&n.kind==='var')n.declarations.forEach(d=>pat(d.id,add)); kids(n).forEach(c=>hoistVar(c,add)) }
  const lex=(body,add)=>body.forEach(n=>{ if(n.type==='ExportNamedDeclaration'&&n.declaration)n=n.declaration; if(n.type==='VariableDeclaration')n.declarations.forEach(d=>pat(d.id,add)); else if((n.type==='FunctionDeclaration'||n.type==='ClassDeclaration')&&n.id)add(n.id.name); else if(n.type==='ImportDeclaration')n.specifiers.forEach(x=>add(x.local.name)) })
  const has=(sc,x)=>{for(let q=sc;q;q=q.p)if(q.s.has(x))return true;return false}
  const patRefs=(p,sc)=>{ if(!p)return; if(p.type==='AssignmentPattern'){patRefs(p.left,sc);walk(p.right,sc)} else if(p.type==='ObjectPattern')p.properties.forEach(q=>{if(q.type==='RestElement')return patRefs(q.argument,sc);if(q.computed)walk(q.key,sc);patRefs(q.value,sc)}); else if(p.type==='ArrayPattern')p.elements.forEach(q=>patRefs(q,sc)); else if(p.type==='RestElement')patRefs(p.argument,sc); else if(p.type!=='Identifier')walk(p,sc)}
  const use=(n,sc)=>{ if(!has(sc,n.name)&&!B.has(n.name)){const a=out.get(n.name)||[];a.push(n.loc.start.line);out.set(n.name,a)} }
  function walk(n,sc){ if(!n)return
    switch(n.type){
    case'Identifier':return use(n,sc)
    case'MemberExpression':walk(n.object,sc);if(n.computed)walk(n.property,sc);return
    case'Property':case'PropertyDefinition':case'MethodDefinition':if(n.computed)walk(n.key,sc);walk(n.value,sc);return
    case'LabeledStatement':return walk(n.body,sc)
    case'BreakStatement':case'ContinueStatement':case'ImportDeclaration':case'MetaProperty':return
    case'UnaryExpression':if(n.operator==='typeof'&&n.argument.type==='Identifier')return;return walk(n.argument,sc)
    case'VariableDeclaration':n.declarations.forEach(d=>{patRefs(d.id,sc);walk(d.init,sc)});return
    case'AssignmentExpression':if(n.left.type==='Identifier')use(n.left,sc);else if(/Pattern/.test(n.left.type)){pat(n.left,x=>{if(!has(sc,x)&&!B.has(x)){const a=out.get(x)||[];a.push(n.loc.start.line);out.set(x,a)}});patRefs(n.left,sc)}else walk(n.left,sc);return walk(n.right,sc)
    case'ClassDeclaration':case'ClassExpression':{const c={s:new Set(n.id?[n.id.name]:[]),p:sc};walk(n.superClass,sc);n.body.body.forEach(x=>walk(x,c));return}
    case'CatchClause':{const c={s:new Set(),p:sc};pat(n.param,x=>c.s.add(x));return walk(n.body,c)}
    case'BlockStatement':case'StaticBlock':case'Program':{const c={s:new Set(),p:sc};lex(n.body,x=>c.s.add(x));if(n.type==='Program')hoistVar(n,x=>c.s.add(x));n.body.forEach(x=>walk(x,c));return}
    case'SwitchStatement':{walk(n.discriminant,sc);const c={s:new Set(),p:sc};n.cases.forEach(k=>lex(k.consequent,x=>c.s.add(x)));n.cases.forEach(k=>{walk(k.test,c);k.consequent.forEach(x=>walk(x,c))});return}
    case'ForStatement':case'ForInStatement':case'ForOfStatement':{const c={s:new Set(),p:sc};const d=n.init||n.left;if(d&&d.type==='VariableDeclaration')d.declarations.forEach(x=>pat(x.id,y=>c.s.add(y)));kids(n).forEach(x=>/Pattern/.test(x.type)?patRefs(x,c):walk(x,c));return}
    }
    if(isFn(n)){const c={s:new Set(),p:sc};if(n.id)c.s.add(n.id.name);n.params.forEach(p=>pat(p,x=>c.s.add(x)));n.params.forEach(p=>patRefs(p,c));if(n.body.type==='BlockStatement'){hoistVar(n.body,x=>c.s.add(x));lex(n.body.body,x=>c.s.add(x));n.body.body.forEach(x=>walk(x,c))}else walk(n.body,c);return}
    kids(n).forEach(x=>walk(x,sc)) }
  walk(ast,null)
  for(const[k,v]of out)console.log(f,k,v.slice(0,8).join(','))
}
